/**
 * SYNTHETIC performance dataset (NOT chain-derived). Writes into the separate performance database:
 *   10,000 addresses from load/accounts.json x 10 deposits of 1,000,000 wei = 100,000 events.
 *   balanceWei = 10,000,000 and nonce = 0 for every address.
 * Uses the SAME schema, indexes and API query path as live data. Block hashes are labelled
 * synthetic: keccak256("andx-synthetic-block:<n>"). Namespace contract is a fixed synthetic address
 * that no live deployment uses, and checkpoint.source = 'synthetic', so the live indexer never
 * writes here. Deterministic and idempotent (skips if already complete).
 */
import { readFileSync } from 'node:fs';
import { keccak256, toHex } from 'viem';
import { createPool, withTx } from '../db/pool.js';
import { migrate } from '../db/migrate.js';
import { log } from '../lib/log.js';

export const SYNTHETIC_CONTRACT = '0x5e7e000000000000000000000000000000005e7e';
const CHAIN_ID = 31337;
const ACCOUNTS = process.env.ACCOUNTS_PATH ?? '/app/load/accounts.json';
const N_BLOCKS = 10_000; // block b holds 10 deposits for addresses (10b .. 10b+9) mod 10,000
const PER_BLOCK = 10;

const h = (s: string) => keccak256(toHex(s));

async function main() {
  const addrs = JSON.parse(readFileSync(ACCOUNTS, 'utf8')) as string[];
  if (addrs.length !== 10_000 || new Set(addrs).size !== 10_000) throw new Error('accounts.json must hold 10,000 unique addresses');
  const pool = createPool(process.env.DATABASE_URL, 4);
  await migrate(pool);
  const done = await pool.query(`SELECT count(*)::int AS n FROM events WHERE chain_id=$1 AND contract=$2`, [CHAIN_ID, SYNTHETIC_CONTRACT]);
  if (done.rows[0].n === N_BLOCKS * PER_BLOCK) {
    log('info', 'synthetic perf dataset already present', { events: done.rows[0].n });
    await pool.end();
    return;
  }
  const t0 = Date.now();
  await withTx(pool, async (c) => {
    await c.query(`DELETE FROM events WHERE chain_id=$1 AND contract=$2`, [CHAIN_ID, SYNTHETIC_CONTRACT]);
    await c.query(`DELETE FROM accounts WHERE chain_id=$1 AND contract=$2`, [CHAIN_ID, SYNTHETIC_CONTRACT]);
    await c.query(`DELETE FROM checkpoints WHERE chain_id=$1 AND contract=$2`, [CHAIN_ID, SYNTHETIC_CONTRACT]);
    await c.query(`DELETE FROM blocks WHERE chain_id=$1 AND contract=$2`, [CHAIN_ID, SYNTHETIC_CONTRACT]);
    const hashes = Array.from({ length: N_BLOCKS + 1 }, (_, n) => h(`andx-synthetic-block:${n}`));
    const nums = Array.from({ length: N_BLOCKS + 1 }, (_, n) => n);
    await c.query(
      `INSERT INTO blocks(chain_id, contract, number, hash, parent_hash, timestamp)
       SELECT $1, $2, n, hs[n+1], CASE WHEN n = 0 THEN $5 ELSE hs[n] END, 1700000000 + n
         FROM unnest($3::bigint[]) AS n, (SELECT $4::text[] AS hs) x`,
      [CHAIN_ID, SYNTHETIC_CONTRACT, nums, hashes, '0x' + '0'.repeat(64)],
    );
    for (let start = 1; start <= N_BLOCKS; start += 1000) {
      const rows = { bh: [] as string[], tx: [] as string[], li: [] as number[], bn: [] as number[], ti: [] as number[], ow: [] as string[] };
      for (let b = start; b < start + 1000; b++) {
        for (let j = 0; j < PER_BLOCK; j++) {
          rows.bh.push(hashes[b]!);
          rows.tx.push(h(`andx-synthetic-tx:${b}:${j}`));
          rows.li.push(j);
          rows.bn.push(b);
          rows.ti.push(j);
          rows.ow.push(addrs[((b - 1) * PER_BLOCK + j) % 10_000]!.toLowerCase());
        }
      }
      await c.query(
        `INSERT INTO events(chain_id, contract, block_hash, tx_hash, log_index, block_number, tx_index, kind, owner, recipient, amount_wei, nonce)
         SELECT $1, $2, bh, tx, li, bn, ti, 'deposit', ow, NULL, 1000000, NULL
           FROM unnest($3::text[], $4::text[], $5::int[], $6::bigint[], $7::int[], $8::text[]) AS t(bh, tx, li, bn, ti, ow)`,
        [CHAIN_ID, SYNTHETIC_CONTRACT, rows.bh, rows.tx, rows.li, rows.bn, rows.ti, rows.ow],
      );
    }
    // Projection derived from the events (same rule the indexer applies).
    await c.query(
      `INSERT INTO accounts(chain_id, contract, owner, balance_wei, nonce)
       SELECT chain_id, contract, owner, sum(amount_wei), 0 FROM events WHERE chain_id=$1 AND contract=$2 GROUP BY 1,2,3`,
      [CHAIN_ID, SYNTHETIC_CONTRACT],
    );
    await c.query(
      `INSERT INTO checkpoints(chain_id, contract, source, deploy_block, block_number, block_hash, chain_head, stale, stale_reason)
       VALUES ($1,$2,'synthetic',1,$3,$4,$3,false,NULL)`,
      [CHAIN_ID, SYNTHETIC_CONTRACT, N_BLOCKS, hashes[N_BLOCKS]],
    );
  });
  await pool.query('ANALYZE events; ANALYZE accounts; ANALYZE blocks;');
  const s = await pool.query(
    `SELECT (SELECT count(*) FROM events WHERE contract=$1)::int AS events,
            (SELECT count(*) FROM accounts WHERE contract=$1)::int AS accounts,
            (SELECT count(DISTINCT balance_wei) FROM accounts WHERE contract=$1)::int AS distinct_balances,
            (SELECT min(balance_wei)::text FROM accounts WHERE contract=$1) AS balance`,
    [SYNTHETIC_CONTRACT],
  );
  log('info', 'SYNTHETIC perf dataset seeded', { ...s.rows[0], ms: Date.now() - t0, contract: SYNTHETIC_CONTRACT });
  await pool.end();
}

main().catch((e) => {
  log('error', 'perf seed failed', { err: (e as Error).stack });
  process.exit(1);
});
