# REPORT — AndX Vault (full-stack)

Numbers are **MEASURED** (output in `evidence/`), **ESTIMATED** or **NOT RUN**. Machine: Apple M1, 8 GB; Docker VM 8 vCPU, 5.8 GiB.

## 1. Implemented / partial / omitted
- **Implemented:** §02 contract, §03 API + projection (reorg 1–3, deep reorg → stale), §04 web flow, §05 scheduler (used for indexer RPC retries), §06 all listed tests, §07 Docker + load baseline.
- **Partial:** §04 browser tests use jsdom + a mock wallet, no Playwright. §07 reconnect burst is a model, not real sockets. §07 the 10,000-VU stage served every request correctly, but p95 was ~2 s with the generator on the same machine, and 190 client timeouts (0.1%) occurred during the ramps (see §7).
- **Omitted:** none.

## 2. Architecture and state
```
 browser ─EIP-1193─> wallet ─tx─> anvil (31337) <─getLogs/getBlock─ indexer (single writer)
    └─ GET /v1 ─> nginx ─> API (4 cluster workers, read-only role) ─one statement per read─> PostgreSQL <─ one transaction ─┘
```
- **Durable:** `blocks`, `events`, `checkpoints`, `retry_jobs`. **Derived:** `accounts` (from `events`) and the in-memory heap (from `retry_jobs`).
- **Indexer step** (`indexer.ts:140`): checkpoint still canonical, else reorg → ≤50 headers with parent links checked → logs must match their header (`verify.ts`) → re-read last header → `commitBatch`.
- **Invariants:** `totalLiability == Σ balances`; `balance ≥ totalLiability`; ≤1 success per (owner, nonce), also a unique index (`001_init.sql:48`); checkpoint = last fully applied block. A projection mismatch halts the indexer (`projection.ts`).

## 3. Data structure
`IndexedPriorityQueue.ts`: binary min-heap on (dueMs, priority, id) + `Map<id, index>`. upsert/cancel O(log n) (map lookup + one sift); peek/size O(1); popDue O(k log n), O(1) when none due. Memory O(n), eager deletion; every write goes through `place()` (`:160`), keeping heap and map in step.
**MEASURED** (`evidence/dsa/`): 100k entries, insert 0.51 µs/op, 100k reschedules/cancels 0.90 µs/op, 125 B/entry; 1M upserts on 10 ids, memory flat. 10,000 random operations × 3 seeds match a simple model.

## 4. Fundamental answers
**1. Atomicity.** `commitBatch` (`store.ts:70`) writes headers, events, projection and checkpoint in one transaction: all visible or none. A separate checkpoint commit would skip events (checkpoint first) or apply them twice (data first) after a crash. Writes lock the checkpoint row (`FOR UPDATE`) and compare its hash (fencing). Each history page is ONE SQL statement (`readModel.ts`, `HISTORY_FIRST_SQL`/`HISTORY_NEXT_SQL`); PostgreSQL runs a statement on one snapshot, so the snapshot row and its events always agree.

**2. Above 2^53.** The seed deposits 9007199254740993 wei: `uint256` in the ABI, `bigint` in viem, `NUMERIC(78,0)` in Postgres, a string in JSON. A JS Number rounds it to …992. EIP-712 hashes the exact value, so one rounded wei breaks or changes the signature.

**3. Nonces.** Authorization nonce: per owner, makes a signature single-use. Sender nonce: orders one account's transactions. Idempotency: replaying an event changes nothing (PK on event identity, `store.ts:109`). Finality: a chain property. UNIQUE can enforce event identity and one withdrawal per (owner, nonce), not signature validity, sender order or finality.

**4. Queue invariant.** Heap order for every parent/child, and `pos[heap[i].id] == i`. The map finds a node in O(1); one sift is O(log n). If a moved node's index isn't updated, `cancel(d)` removes the wrong job (test "demonstrates what breaks…").

**5. ERC-1271 / replicas.** For contract owners, call `isValidSignature` instead of ecrecover, inside the reentrancy guard with a gas cap. API replicas are stateless and scale out; only one indexer writes (advisory lock, `lease.ts:33`, plus checkpoint fencing).

## 5. Threat model
**Assets:** vault ETH, signatures, projection. **Untrusted:** clients, submitters, recipients, RPC, browser.
**Controls:** signatures bind all fields and the domain; reentrancy guard; RPC cross-checks; input limits, 2 s query timeout, 429 rate limit; HMAC cursors; CSP; SELECT-only API role; no internal details in errors. Read data is public chain data, so the API needs no credentials.
**Top risks:**
1. **Lying RPC** — mitigate with ≥2 providers and confirmation depth; residual: one local node.
2. **Phishing signature** — wallet shows typed fields, app review step, short deadlines; residual: blind approval.
3. **API abuse** — per-replica limiter; mitigate with a shared limiter and CDN cache; residual: distributed sources.

## 6. Test matrix (`make test`: 27 forge + 70 backend + 30 web pass)
| Case | Command | Result | Evidence |
|---|---|---|---|
| all §06 contract cases (signer/domain, fields, high-s, replay, deadline, overdraft, callback, reverting recipient, 2^53+1) | `make test-contracts` | pass | `evidence/tests/forge-test.txt` |
| invariants 128×64, 3 owners | `make test-contracts` | 3,837 successful withdrawals, 0 invalid accepted | `evidence/tests/invariant-success-counts.json` |
| mutation: nonce increment removed | `make mutation` | killed (18 failures) | `evidence/mutation/` |
| duplicates, out-of-order, RPC timeout/429, bad log/header, crash mid-commit, reorg 1–4 | `make test-backend` | pass | `evidence/tests/backend-vitest.json` |
| real anvil reorg, cursor across reorg, API bounds, 429 | `make test-backend` | pass | same |
| concurrent nonce reuse (20 submitters) | `make test-backend` | 1 success, 19 revert | `evidence/race/` |
| wrong chain, account change, rejected/pending/reverted tx, XSS | `make test-web` | pass | `evidence/tests/web-vitest.json` |
| kill indexer 6× during 150 txs | `./scripts/kill-restart.sh` | 0 mismatches | `evidence/recovery/` |

## 7. Performance
Synthetic DB: 10,000 accounts / 100,000 events, same API code path.

| Run | Status | Result |
|---|---|---|
| 100 VUs steady 60 s | MEASURED | 1,195 req, 0 failed, history p95 5.5 ms |
| 100/s × 60 s | MEASURED | 6,001 req, 0 failed, 0 dropped, p95 3.0 ms |
| 2,000/s | MEASURED | 1,997/s achieved, 0 failed, 166 dropped, p95 3.5 ms |
| full ramp, 1,000 VUs steady 60 s | MEASURED | 11,975 req, 0 failed, history p95 3.6 ms |
| full ramp, 10,000 VUs steady 120 s | MEASURED | 63,455 req, **0 failed**, all correct, p95 2.0 s; 190 client timeouts during ramps (0.1%) |
| same, before optimization | MEASURED | 48,557 req, 36.6% failed (DB pool timeouts → 503) |
| reconnect 1,000 clients | MODEL | immediate retry peak 10k/s; backoff + jitter 2,030/s |

**Optimization (MEASURED, before → after):** history went from 5 DB round trips (connect, BEGIN, checkpoint, events, COMMIT) to one prepared statement; Fastify response schemas serialize JSON; the API runs as a Node cluster (4 workers × 10 DB connections). 10,000-VU failures 36.6% → 0%; 2,000/s dropped iterations 690 → 166. Plans: index scans only, 0.05–0.7 ms (`query-plan.txt`).
**Bottleneck:** now the load generator. During the 10,000-VU stage k6 used 4–6 of 8 vCPUs while the API used 0.2–2 of its 4 worker cores and PostgreSQL under 1 (`full-20261204T193806Z-docker-stats.txt`). **Limit:** generator and service share one machine, so the 2 s p95 at 10,000 VUs includes client-side contention; it is not a pure service latency.
**Scaling (ESTIMATED):** 10,000 users at one request per ~5 s ≈ 2,000 req/s, which the 2,000/s run sustained with p95 3.5 ms. Beyond one machine: API replicas with bounded pools and PgBouncer, global rate limits with fast 429s, client backoff with jitter. A cache was not added: per-account reads already take <1 ms and a cache would add staleness. Chain settlement is separate from read capacity; the indexer stays single-writer.

## 8. Main limitation and next fix
The 10,000-VU latency was measured with the load generator on the same 8-core laptop as the service, so it reflects generator contention. **Next:** generate load from 2–3 separate machines with disjoint `ID_OFFSET`s against API replicas and merge the raw results.
