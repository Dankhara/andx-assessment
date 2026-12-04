import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { encodeCursor } from '../src/api/cursor.js';
import { HISTORY_FIRST_SQL, HISTORY_NEXT_SQL } from '../src/api/readModel.js';
import { buildServer } from '../src/api/server.js';
import { setupFake, freshDb, addr, deposit, withdrawal, drain, api, TEST_DB } from './helpers.js';

const alice = addr('api-alice');
const bob = addr('api-bob');

describe('read API', () => {
  let pool: pg.Pool;
  let app: FastifyInstance;
  let ns: { chainId: number; contract: string };

  beforeAll(async () => {
    pool = await freshDb();
    const f = await setupFake(pool, 'api');
    ns = f.ns;
    // 130 events for alice across several blocks, plus a withdrawal
    for (let b = 0; b < 13; b++) f.chain.mine(Array.from({ length: 10 }, (_, j) => deposit(alice, String(1000 + b * 10 + j), `api-${b}-${j}`)));
    f.chain.mine([withdrawal(alice, bob, '5', '0', 'api-w')]);
    await drain(f.indexer);
    app = await api(pool, ns);
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('account: exact fields, decimal strings, address normalized', async () => {
    const r = await app.inject(`/v1/accounts/${alice.toUpperCase().replace('0X', '0x')}`);
    expect(r.statusCode).toBe(200);
    const b = r.json();
    expect(Object.keys(b).sort()).toEqual(['address', 'balanceWei', 'chainHead', 'indexedBlock', 'indexedHash', 'nonce', 'stale']);
    expect(b.address).toBe(alice);
    expect(typeof b.balanceWei).toBe('string');
    expect(b.nonce).toBe('1');
  });

  it('unknown valid account: zero balance, nonce zero, empty history', async () => {
    const who = addr('nobody');
    expect((await app.inject(`/v1/accounts/${who}`)).json()).toMatchObject({ balanceWei: '0', nonce: '0' });
    expect((await app.inject(`/v1/accounts/${who}/history`)).json()).toMatchObject({ items: [], nextCursor: null });
  });

  it.each([
    '0x123',
    '0x' + 'g'.repeat(40),
    alice + '00',
    alice.slice(2),
    '%3Cscript%3Ealert(1)%3C%2Fscript%3E',
    "0x' OR 1=1 --",
  ])('malformed address %s -> 400', async (a) => {
    const r = await app.inject(`/v1/accounts/${a}`);
    expect(r.statusCode).toBe(400);
    expect(r.json().code).toBe('INVALID_ADDRESS');
    expect(r.body).not.toContain('<script>'); // input is never reflected
  });

  it.each(['0', '101', '-1', '1.5', 'abc', '', '1e2', '0x10', '%20 5'])('limit=%s -> 400', async (l) => {
    const r = await app.inject(`/v1/accounts/${alice}/history?limit=${l}`);
    expect(r.statusCode).toBe(400);
    expect(r.json().code).toBe('INVALID_LIMIT');
  });

  it('limit bounds 1 and 100 accepted; default 50; page is bounded', async () => {
    expect((await app.inject(`/v1/accounts/${alice}/history?limit=1`)).json().items).toHaveLength(1);
    expect((await app.inject(`/v1/accounts/${alice}/history?limit=100`)).json().items).toHaveLength(100);
    expect((await app.inject(`/v1/accounts/${alice}/history`)).json().items).toHaveLength(50);
  });

  it('unknown or repeated query parameters -> 400', async () => {
    expect((await app.inject(`/v1/accounts/${alice}/history?offset=5`)).statusCode).toBe(400);
    expect((await app.inject(`/v1/accounts/${alice}/history?limit=5&limit=6`)).statusCode).toBe(400);
  });

  it('full pagination: newest first by (block, txIndex, logIndex), no duplicates, all 131 items', async () => {
    const seen: Array<{ id: string; blockNumber: number; transactionIndex: number; logIndex: number }> = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const r = await app.inject(`/v1/accounts/${alice}/history?limit=40${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      expect(r.statusCode).toBe(200);
      seen.push(...r.json().items);
      cursor = r.json().nextCursor;
      pages++;
    } while (cursor);
    expect(pages).toBe(4);
    expect(seen).toHaveLength(131);
    expect(new Set(seen.map((x) => x.id)).size).toBe(131);
    for (let i = 1; i < seen.length; i++) {
      const a = seen[i - 1]!;
      const b = seen[i]!;
      const cmp = a.blockNumber - b.blockNumber || a.transactionIndex - b.transactionIndex || a.logIndex - b.logIndex;
      expect(cmp).toBeGreaterThan(0);
    }
    expect(seen[0]).toMatchObject({ kind: 'withdrawal', recipient: bob, nonce: '0' });
    expect(seen.at(-1)).toMatchObject({ kind: 'deposit', recipient: null, nonce: null, amountWei: '1000' });
  });

  it('tampered, forged, oversized or foreign-account cursors -> 400', async () => {
    const p = (await app.inject(`/v1/accounts/${alice}/history?limit=2`)).json();
    const c: string = p.nextCursor;
    const [body, mac] = c.split('.');
    const flipped = body!.slice(0, -2) + (body!.at(-2) === 'A' ? 'B' : 'A') + body!.at(-1);
    for (const bad of [`${flipped}.${mac}`, 'x', 'a.b', c + 'x', 'A'.repeat(700) + '.b', `${body}.${'A'.repeat(43)}`]) {
      const r = await app.inject(`/v1/accounts/${alice}/history?cursor=${encodeURIComponent(bad)}`);
      expect(r.statusCode, bad.slice(0, 20)).toBe(400);
      expect(r.json().code).toBe('INVALID_CURSOR');
    }
    // valid cursor, other account
    const r = await app.inject(`/v1/accounts/${bob}/history?cursor=${encodeURIComponent(c)}`);
    expect(r.statusCode).toBe(400);
    // forged with a wrong secret
    const forged = encodeCursor({ v: 1, owner: alice, chainId: 31337, contract: ns.contract, snapBlock: 1, snapHash: '0x' + '0'.repeat(64), b: 0, t: 0, l: 0 }, 'not-the-secret');
    expect((await app.inject(`/v1/accounts/${alice}/history?cursor=${encodeURIComponent(forged)}`)).statusCode).toBe(400);
  });

  it('rate limiting returns 429 with a code (never a fast "success")', async () => {
    const limited = await api(pool, ns, { rateLimitPerMin: 3 });
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) codes.push((await limited.inject(`/v1/accounts/${alice}`)).statusCode);
    expect(codes).toEqual([200, 200, 200, 429, 429]);
    const r = await limited.inject(`/v1/accounts/${alice}`);
    expect(r.json().code).toBe('RATE_LIMITED');
    await limited.close();
  });

  it('expensive queries are bounded by statement_timeout and fail as 503 without leaking SQL', async () => {
    const slowPool = new pg.Pool({ connectionString: TEST_DB, max: 2, statement_timeout: 1 });
    // Make the history statement slow (pg_sleep) so statement_timeout cancels it.
    const query = slowPool.query.bind(slowPool) as (q: unknown, v?: unknown) => Promise<unknown>;
    (slowPool as unknown as { query: typeof query }).query = (q, v) =>
      typeof q === 'object' && String((q as { name?: string }).name).startsWith('history') ? query('SELECT pg_sleep(0.2)') : query(q, v);
    const s = await buildServer({ pool: slowPool, namespace: () => ns, cursorSecret: 'test-secret', rateLimitPerMin: 1000, staleLagBlocks: 5, heartbeatStaleMs: 60000 });
    const r = await s.inject(`/v1/accounts/${alice}/history`);
    expect(r.statusCode).toBe(503);
    expect(r.json()).toEqual({ code: 'UNAVAILABLE', message: 'temporarily unavailable' });
    await s.close();
    await slowPool.end();
  });

  it('/health is not ready before migrations; ready after', async () => {
    const admin = new pg.Pool({ connectionString: TEST_DB, max: 1 });
    await admin.query('DROP SCHEMA IF EXISTS premig CASCADE; CREATE SCHEMA premig;');
    const empty = new pg.Pool({ connectionString: TEST_DB, max: 2, options: '-c search_path=premig' });
    const s = await buildServer({ pool: empty, namespace: () => ns, cursorSecret: 'x', rateLimitPerMin: 1000, staleLagBlocks: 5, heartbeatStaleMs: 60000 });
    const r = await s.inject('/health');
    expect(r.statusCode).toBe(503);
    expect(r.json()).toMatchObject({ ready: false, db: 'ok', migrations: { ok: false } });
    await s.close();
    await empty.end();
    await admin.query('DROP SCHEMA premig CASCADE');
    await admin.end();
    const ok = await app.inject('/health');
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ ready: true, indexer: { status: 'ok', lagBlocks: 0 } });
  });

  it('the real history queries are served by the owner history index without a Sort', async () => {
    // Tiny table here, so force the planner to show whether the index CAN serve the query.
    // The real-size plan (100k synthetic events) is captured in evidence/load/query-plan.txt.
    const c = await pool.connect();
    await c.query('SET enable_seqscan = off');
    const tip = (await c.query('SELECT block_number, block_hash FROM checkpoints WHERE chain_id=$1 AND contract=$2', [ns.chainId, ns.contract])).rows[0];
    const plans = [
      await c.query(`EXPLAIN (FORMAT JSON) ${HISTORY_FIRST_SQL}`, [ns.chainId, ns.contract, alice, 51]),
      await c.query(`EXPLAIN (FORMAT JSON) ${HISTORY_NEXT_SQL}`, [ns.chainId, ns.contract, alice, 51, tip.block_number, tip.block_hash, 1000, 0, 0]),
    ];
    await c.query('RESET enable_seqscan');
    c.release();
    for (const plan of plans) {
      const txt = JSON.stringify(plan.rows[0]);
      expect(txt).toContain('events_owner_history');
      expect(txt).not.toContain('"Sort"');
    }
  });

  it('the API database role can read but cannot modify the projection', async () => {
    const readerUrl = TEST_DB.replace(/\/\/[^@]+@/, '//andx_reader:andx-reader-local-only@');
    const reader = new pg.Pool({ connectionString: readerUrl, max: 1 });
    expect((await reader.query('SELECT count(*)::int AS n FROM events')).rows[0].n).toBeGreaterThan(0);
    for (const sql of ["UPDATE accounts SET balance_wei = 0", "DELETE FROM events", "INSERT INTO retry_jobs(chain_id, contract, id, from_block, to_block, due_ms, priority) VALUES (1,'x','x',1,1,1,1)"]) {
      await expect(reader.query(sql)).rejects.toThrow(/permission denied/);
    }
    await reader.end();
  });
});
