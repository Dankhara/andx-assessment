# Architecture

How the system fits together, from `make up` to a withdrawal showing in the app.

## Big picture
```
Browser ──(wallet signs)──> anvil: AndxVault contract        ← writes go to the chain
   ▲                              │ Deposited / Withdrawn events
   │                              ▼
   │                       indexer (polls ~1 s, verifies, one atomic DB transaction)
   │                              │
   └── nginx ── API ── PostgreSQL <┘                         ← reads come from the database
```
- **Writes** (deposit, withdraw) go browser → wallet → chain. The backend is never in the money path and holds no keys.
- **Reads** (balances, history) go browser → nginx → API → PostgreSQL, using data the indexer copied from the chain.

## Wallet vs vault
| | Wallet | Vault |
|---|---|---|
| What | ETH an address holds itself | One shared contract (`0x5fbd…0aa3`) holding everyone's deposits |
| Per user | Each user has their own | One ledger entry per user: `balances[address]` |
| Controlled by | The user's private key | Contract rules only: no owner, no admin, no backend keys |
| Shown in app | "In your wallet" (read live via `eth_getBalance`) | "In the vault" (from the indexer, via the API) |

- **Deposit:** the sender pays ETH and is credited: `balances[msg.sender] += msg.value`. There is no deposit on behalf of someone else, and no transfer inside the vault.
- **Withdraw:** the owner signs an EIP-712 message (owner, recipient, amount, nonce, deadline) and **anyone** may submit it. The contract debits `auth.owner` and pays native ETH to `auth.recipient`'s **wallet**; the submitter only pays gas. The recipient's vault balance does not change.
- The signature binds every field and the domain (name, version, chainId, contract), so a submitter cannot change the recipient or amount, and a signature works only once (nonce) and only until its deadline.
- Invariants: `totalLiability == Σ balances` and `vault ETH ≥ totalLiability`.

## `make up`
Runs `docker compose up -d --build --wait anvil db api indexer web`: it builds the two images, starts in the background, and waits for health checks (no sleeps).

| Container | What it is | Port | Healthy when |
|---|---|---|---|
| anvil | Local chain, chainId 31337, 30 test accounts × 10,000 ETH; state in `anvil-data` | 8545 | answers `cast block-number` |
| db | PostgreSQL 17; data in `pg-data`; first start creates the read-only `andx_reader` role and the `andx_test` DB | 55432 | `pg_isready` |
| indexer | Runs migrations, then waits for `deployments.json` | — | running |
| api | Fastify, 2 cluster workers, read-only DB role | 8080 | `/health` returns 200 |
| web | nginx serving the React app; proxies `/v1` and `/health` to the API | 5173 | page loads |

Images: `backend/Dockerfile` compiles the contract (Foundry) and the TypeScript; `web/Dockerfile` builds React and serves it with nginx.

## `make seed`
Runs the one-off `seed` container (`backend/src/seed/deploy.ts`):
1. Deploys AndxVault (block 1) if it isn't already deployed.
2. Writes `deployments.json` (chainId, address, deploy block/hash) to the `deploy-data` volume and the project folder.
3. Adds demo data: deposits, a 2^53+1 wei deposit, and a withdrawal signed by one account and submitted by another. Skipped if already present.

A few seconds later the indexer finds `deployments.json`, takes the writer lock and indexes from the deploy block; `/health` reports the indexer `ok`.

## Indexer
**Scope:** only the vault contract's events, only `Deposited` and `Withdrawn`:
```ts
client.getLogs({ address: vault, events: [Deposited, Withdrawn], fromBlock, toBlock })
```
It ignores wallet-to-wallet transfers, other contracts and wallet balances. It does read every block **header** (number, hash, parent hash) to verify the hash chain, detect reorgs and confirm each log belongs to the block being committed.

**One step** (`backend/src/indexer/indexer.ts`):
1. Is the checkpoint block still canonical? If not → reorg handling.
2. Fetch up to 50 headers; each must link to the previous one (`verify.ts`).
3. Fetch logs; each must match its header hash; identical duplicates are dropped and conflicting ones rejected.
4. Re-read the last header; if it changed, re-plan.
5. `commitBatch` (`store.ts`): blocks, events, balances/nonces and the checkpoint in **one transaction**.

**Failure handling:**
- **Reorgs:** depth 1–3 are rolled back and replayed; deeper → halt with `stale=true`.
- **RPC errors:** timeouts and 429s are retried with backoff through the custom priority queue (`scheduler/IndexedPriorityQueue.ts`), persisted in `retry_jobs`.
- **Single writer:** enforced by a Postgres advisory lock plus checkpoint fencing.
- **Staleness:** reported when the indexer lags more than 5 blocks, the RPC fails, or the heartbeat is old.

Every row is namespaced by `(chain_id, contract)`, so a new deployment never mixes with old data.

## API
| Endpoint | Returns |
|---|---|
| `GET /health` | DB, migrations and indexer status; not ready before migrations |
| `GET /v1/config` | chainId, contract, deploy block |
| `GET /v1/accounts/:address` | `balanceWei`, `nonce`, indexed block/hash, chain head, `stale` |
| `GET /v1/accounts/:address/history?limit&cursor` | owner's events, newest first, with an HMAC-signed snapshot cursor; 409 `CURSOR_REORG` if the snapshot was reorged away |

Each read is one prepared SQL statement (one consistent snapshot) on an index; money is a decimal string, never a JS Number.

## Web app (`web/src`)
- `App.tsx`: composition only.
- `components/`: the screen pieces.
- `hooks/`: wallet connection, account data, the deposit and withdraw flows.
- `services/`: API client, wallet (EIP-1193 / EIP-712), and the TEST-ONLY demo wallet.

Success is shown only after the transaction is **mined and indexed**. Final means ≥4 confirmations, because the indexer repairs reorgs of up to 3 blocks.

## Other commands
| Command | What happens |
|---|---|
| `make test` | forge (contract), backend vitest (own `anvil-test` chain and `andx_test` DB), web vitest, mutation check; demo data is untouched |
| `make dsa` | Priority-queue adapter: JSON lines in, JSON lines out |
| `make load` | Separate perf DB + perf API (55433 / 8081), synthetic 10k accounts / 100k events, then k6 |
| `make down` | Stop containers; volumes keep chain and DB |
| `make reset` | Delete volumes, then `make up` and `make seed` |

## Volumes
| Volume | Holds |
|---|---|
| `anvil-data` | Blockchain state |
| `pg-data` | Main DB and `andx_test` |
| `pg-perf-data` | Synthetic performance DB |
| `deploy-data` | `deployments.json` |
| `foundry-home` | Compiler cache |
