# Evidence index (every file comes from a command that was actually run)

| Path | Produced by | Content |
|---|---|---|
| tests/forge-test.txt, tests/forge-gas-report.txt | `make test-contracts` | forge unit/fuzz/invariant output (-vv), gas report |
| tests/invariant-success-counts.json | `make test-contracts` | successful actions summed over all invariant runs |
| tests/backend-vitest.json, tests/web-vitest.json | `make test-backend`, `make test-web` | machine-readable vitest results |
| mutation/ | `make mutation` | mutant diff, forge output with the mutant, KILLED result |
| dsa/random-diff-seed-*.json | backend tests | seeded 10,000-op differential runs (seed, op counts) |
| dsa/bench-*.json | `make bench` | scheduler timings, memory, hardware, seed, op counts |
| race/*.json | `chain.test.ts` | 20-way race receipts, payouts, events, projection vs chain |
| recovery/ | `scripts/kill-restart.sh` | SIGKILL drill log and reconcile result |
| load/<profile>-<ts>.json.gz | `make load PROFILE=…` | raw k6 JSON (gzip) |
| load/<profile>-<ts>-summary.json, -stdout.txt | `make load` | k6 summary and console output |
| load/<profile>-<ts>-breakdown.json | `python3 -I load/analyze.py <raw>` | per endpoint × phase p50/p95/p99, status codes, semantic checks, dropped iterations |
| load/full-*.json.gz, -summary.json, -breakdown.json, -stdout.txt | `make load PROFILE=full` | 10,000-VU ramp: raw samples, k6 summary, per-stage/endpoint breakdown |
| load/full-<ts>-docker-stats.txt | `docker stats` sampled every ~10 s during each full run | CPU/memory of api-perf, db-perf, k6. `191848Z` = before the API optimization, `193806Z` = after |

The `full-20261204T191848Z` run (before the API optimization) keeps only its k6 summary, per-stage breakdown and CPU/memory stats; its raw samples (27 MB) were not retained. The `193806Z` run (current code) keeps raw samples.
| load/query-plan.txt | EXPLAIN (ANALYZE, BUFFERS) on the perf DB | history first page, keyset continuation, account |
| load/reconnect-*.json | `make reconnect` | reconnect-burst MODEL (simulated clients) |

All load runs target the SYNTHETIC performance dataset (`api-perf`, contract `0x5e7e…5e7e`), not chain-derived data.
Chain-derived correctness evidence is in `race/`, `recovery/` and the test outputs.
