# AndX vault - every target runs in Docker; no host Node/Foundry needed.
SHELL := /bin/bash
COMPOSE := docker compose
PROFILE ?= baseline
TARGET ?= http://api-perf:8080
STAMP := $(shell date -u +%Y%m%dT%H%M%SZ)

.PHONY: up seed seed-perf test test-contracts test-backend test-web mutation dsa load load-race reconnect bench down reset logs ps

up: ## Build and start chain, db, api, indexer, web; waits for health checks. Idempotent; never resets data.
	$(COMPOSE) up -d --build --wait anvil db api indexer web
	@echo "web http://127.0.0.1:5173  api http://127.0.0.1:8080  rpc http://127.0.0.1:8545"
	@echo "Next: make seed (deploys AndxVault if needed, writes deployments.json, demo data)"

seed: ## Deploy (if needed) + deterministic demo data; writes ./deployments.json. Idempotent.
	$(COMPOSE) up -d --wait anvil db
	$(COMPOSE) --profile tools run --rm seed
	@cat deployments.json

seed-perf: ## SYNTHETIC 10,000 accounts / 100,000 events into the separate performance DB. Idempotent.
	$(COMPOSE) --profile perf up -d --wait db-perf
	$(COMPOSE) --profile perf run --rm perf-seed
	$(COMPOSE) --profile perf up -d --wait api-perf

test: test-contracts test-backend test-web mutation ## All automated tests (nonzero on failure).
	@echo "ALL TESTS PASSED"

test-contracts:
	@mkdir -p evidence/tests contracts/invariant-metrics && rm -f contracts/invariant-metrics/runs.csv
	$(COMPOSE) --profile test run --rm forge test -vv 2>&1 | tee evidence/tests/forge-test.txt; exit $${PIPESTATUS[0]}
	@awk -F, '{r++; d+=$$1; w+=$$2; cb+=$$3; ia+=$$4; acc+=$$5; t+=$$6} END {printf "{\"runs\":%d,\"depositsOk\":%d,\"withdrawalsOk\":%d,\"withdrawalsToCallbackOk\":%d,\"invalidAttempts\":%d,\"invalidAccepted\":%d,\"timeWarps\":%d}\n", r,d,w,cb,ia,acc,t}' contracts/invariant-metrics/runs.csv | tee evidence/tests/invariant-success-counts.json
	$(COMPOSE) --profile test run --rm forge test --gas-report --match-contract AndxVaultTest > evidence/tests/forge-gas-report.txt 2>&1

test-backend:
	@mkdir -p evidence/tests
	$(COMPOSE) --profile test build test-backend
	$(COMPOSE) --profile test run --rm test-backend; rc=$$?; $(COMPOSE) --profile test rm -sf anvil-test >/dev/null 2>&1; exit $$rc

test-web:
	@mkdir -p evidence/tests
	$(COMPOSE) --profile test build test-web
	$(COMPOSE) --profile test run --rm test-web

mutation: ## Remove the nonce increment in a copy; the suite must fail.
	@mkdir -p evidence/mutation
	$(COMPOSE) --profile test run --rm -v ./evidence:/evidence -v ./scripts:/scripts:ro --entrypoint sh forge /scripts/mutation.sh

dsa: ## JSON-lines scheduler adapter on stdin/stdout.
	@$(COMPOSE) --profile tools run --rm -T --no-deps dsa

bench: ## Scheduler benchmark (10k/100k live entries, 100k reschedules/cancels, churn).
	@mkdir -p evidence/dsa
	$(COMPOSE) --profile tools run --rm -T --no-deps -v ./evidence:/app/evidence --user root dsa node --expose-gc dist/bench/scheduler.bench.js | tee evidence/dsa/bench-$(STAMP).json

load: seed-perf ## Bounded k6 run. PROFILE=baseline|arrival|arrival-capacity|full  TARGET=<api url>
	@mkdir -p evidence/load
	@if [ "$(PROFILE)" = "full" ]; then echo "PROFILE=full ramps to 10,000 VUs (explicitly requested)"; fi
	$(COMPOSE) --profile tools run --rm k6 run -e ROLE=fullstack -e PROFILE=$(PROFILE) -e TARGET=$(TARGET) \
	  $(if $(RATE),-e RATE=$(RATE)) $(if $(PRE_VUS),-e PRE_VUS=$(PRE_VUS)) $(if $(MAX_VUS),-e MAX_VUS=$(MAX_VUS)) \
	  --out json=/evidence/load/$(PROFILE)-$(STAMP).json.gz --summary-trend-stats "avg,min,med,max,p(90),p(95),p(99)" --summary-export=/evidence/load/$(PROFILE)-$(STAMP)-summary.json \
	  /scripts/read-workload.js 2>&1 | tee evidence/load/$(PROFILE)-$(STAMP)-stdout.txt; exit $${PIPESTATUS[0]}

reconnect: ## Reconnect-burst model: 1,000 clients, immediate retry vs backoff+jitter.
	@mkdir -p evidence/load
	$(COMPOSE) --profile tools run --rm -T --no-deps -v ./evidence:/app/evidence --user root dsa node dist/src/tools/reconnect.js | tee evidence/load/reconnect-$(STAMP).json

down: ## Stop everything; named volumes (chain, db, perf db) are preserved.
	$(COMPOSE) --profile perf --profile tools --profile test down

reset: ## DESTROYS this project's local data (chain state, both databases, deployments) and recreates it.
	@echo "Removing andx volumes: anvil-data pg-data pg-perf-data deploy-data foundry-home"
	$(COMPOSE) --profile perf --profile tools --profile test down -v
	rm -f deployments.json
	$(MAKE) up
	$(MAKE) seed

logs:
	$(COMPOSE) logs -f --tail=50 indexer api

ps:
	$(COMPOSE) ps
