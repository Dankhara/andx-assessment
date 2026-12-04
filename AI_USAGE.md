# AI usage

**Tools:** Claude Code (CLI) with Claude Opus 5.5, December 2026.

**Areas assisted:**
- **Understanding the requirements:** reading the brief, breaking it into tasks and checking nothing was missed.
- **Development:** contract, indexer, API, scheduler, web app, Docker setup and docs, written with AI under my direction. I made the decisions (stack, structure, wallet options) and reviewed the code.
- **Testing:** writing the test cases and running tests, load tests and recovery drills, some of which I also checked myself.

**External code and licenses:** OpenZeppelin Contracts v5.7.0 and forge-std v1.17.0 (vendored, unmodified; MIT/Apache-2.0); npm packages fastify, pg, viem, react, vite, vitest (MIT, pinned in lockfiles); the supplied k6 starter `load/read-workload.js` (unmodified). The scheduler is hand-written, with no heap or queue package.

**Two suggestions corrected:**
1. **Event insert used a bare `ON CONFLICT DO NOTHING`.** A test showed it also silently dropped a second withdrawal for the same (owner, nonce). Fixed to ignore only true duplicates and halt on a nonce conflict (`backend/src/indexer/store.ts`).
2. **A test asserted the history query never does a sequential scan.** That's wrong on a tiny test table, where Postgres rightly scans. It was replaced by a query-shape check, plus a real `EXPLAIN ANALYZE` on the 100k-event dataset (`evidence/load/query-plan.txt`).

**How I validated:** every number in REPORT comes from a run whose raw output is in `evidence/`. I ran the full reviewer sequence (`make up`, `make seed`, `make test`, `make dsa`, `make load`, kill/restart drill) from a clean copy, and reviewed the key paths myself: signature checks, atomic commit, reorg rollback and cursor pagination.
