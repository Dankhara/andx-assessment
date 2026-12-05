# AndX Vault

Native-ETH vault with EIP-712 signed withdrawals (Solidity/Foundry), a TypeScript indexer and read API (Fastify + PostgreSQL), and a React web app. Everything runs in Docker.
How it fits together: `ARCHITECTURE.md`. Design, evidence and limitations: `REPORT.md`. AI assistance: `AI_USAGE.md`.

## Prerequisites
- Docker with Compose v2 (Docker Desktop running)
- `make` and `git`
- Free ports: 5173, 8080, 8081, 8545, 55432, 55433
- Optional: `python3` and `curl`, only for `scripts/kill-restart.sh` and `load/analyze.py`

No host Node, Foundry, PostgreSQL or k6 is needed. The first run downloads about 1.5 GB of images.

## Start
```bash
make up      # build and start chain, database, API, indexer, web; waits for health checks
make seed    # deploy the vault if needed, write deployments.json, add demo data
```
Open http://127.0.0.1:5173 and choose **Use demo wallet (TEST ONLY)**, or connect MetaMask to `http://127.0.0.1:8545` (chainId 31337).
Check the API: `curl -s 127.0.0.1:8080/health` → `"ready":true`; the indexer reports `"status":"ok"` a few seconds after `make seed`.

## Test
```bash
make test    # contracts + backend + web + mutation check; nonzero on any failure
```
Expected: 27 forge + 70 backend + 36 web tests pass, `MUTANT KILLED`, `ALL TESTS PASSED`. Outputs go to `evidence/tests/`.

## All commands
| Command | What it does |
|---|---|
| `make up` | Start the stack. Idempotent; never deletes data. |
| `make seed` | Deploy and seed demo data. Idempotent. |
| `make test` | All automated tests. |
| `make dsa` | Scheduler adapter: one JSON operation per stdin line, one JSON result per stdout line. |
| `make load` | Bounded k6 run on the **synthetic** perf dataset. `PROFILE=baseline` (default, 100 VUs) \| `arrival` (100/s) \| `arrival-capacity` (2,000/s) \| `full` (10,000-VU ramp, only when named). |
| `make bench` / `make reconnect` | Scheduler benchmark / reconnect-burst model. |
| `./scripts/kill-restart.sh` | Kill the indexer 6× during live traffic, then reconcile with the chain. |
| `make down` | Stop; chain and databases are kept in named volumes. |
| `make reset` | **Destroys** this project's volumes and `deployments.json`, then runs `make up` and `make seed`. |

## Ports (loopback only)
| Service | Port |
|---|---|
| web | 5173 |
| API | 8080 |
| anvil (chainId 31337) | 8545 |
| PostgreSQL (normal + test DB) | 55432 |
| perf API / perf DB (`make load` only) | 8081 / 55433 |

## Versions (pinned)
| Component | Version |
|---|---|
| Foundry | `ghcr.io/foundry-rs/foundry:v1.4.0` (`sha256:f6a3fd20…5239e04`), solc 0.8.28 |
| Libraries | OpenZeppelin v5.7.0, forge-std v1.17.0 (vendored in `contracts/lib`) |
| PostgreSQL | `postgres:17.6-alpine` (`sha256:ef257d85…eee94`) |
| Node | `node:22.20.0-alpine` (`sha256:dbcedd8a…6225af`) |
| nginx | `nginx:1.28.0-alpine` (`sha256:30f1c0d7…158284`) |
| k6 | `grafana/k6:0.55.0` (`sha256:b24f418f…e7df2`) |
| npm | exact versions in `package.json`, locked in `package-lock.json` |

## Test-only material
Keys are Anvil's **public** dev mnemonic (`test test … junk`), labelled TEST-ONLY. Database passwords and `CURSOR_SECRET` are local dummies. There are no real secrets.

## Assumptions
- **Confirmations:** the indexer follows the head and repairs reorgs up to 3 blocks; the UI treats a transaction as final only at ≥4 confirmations.
- Direct ETH transfers to the vault revert; forced ETH can exist, so the invariant is `balance ≥ totalLiability`.
- When the indexer is stale, the API keeps serving the last consistent snapshot with `stale=true`; `/health` lists the reasons.
- Cursors are HMAC-signed, scoped to an account and snapshot, and don't expire; a non-canonical snapshot returns 409 `CURSOR_REORG`.

## Incomplete
- 10,000-VU profile (`make load PROFILE=full`): every request in the 10,000-VU stage succeeded with correct data, but p95 was ~2 s because the k6 generator shares the laptop; 190 client timeouts (0.1%) during ramps fail k6's strict `rate==1` threshold. See REPORT §7.
- No Playwright E2E: the browser flow is tested in jsdom with a mock wallet and shown with a real wallet in the recording.
