/**
 * fixtures/reorg.json driven through the REAL Indexer + Store + API (not a separate reducer):
 * symbolic hashes/owners/txs are mapped to hex, served by an in-memory chain.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type pg from 'pg';
import { Indexer } from '../src/indexer/indexer.js';
import { Store } from '../src/indexer/store.js';
import type { ChainEvent } from '../src/indexer/types.js';
import { FakeChain, freshDb, hex32, addr, defaultOpts, balances, liability, eventCount, api, drain } from './helpers.js';

interface FxEvent {
  height: number;
  hash: string;
  parent: string;
  tx: string;
  kind: 'deposit' | 'withdrawal';
  owner: string;
  recipient?: string;
  amount: string;
  nonce?: string;
}
const fx = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../fixtures/reorg.json'), 'utf8'));

const H = (s: string) => hex32(`fixture-hash:${s}`);
const A = (s: string) => addr(`fixture-owner:${s}`);
const T = (s: string) => hex32(`fixture-tx:${s}`);

function load(chain: FakeChain, branch: FxEvent[]) {
  for (const b of branch) {
    chain.blocks.push({ number: b.height, hash: H(b.hash), parentHash: H(b.parent), timestamp: 1_700_000_000 + b.height });
    const ev: ChainEvent = {
      blockNumber: b.height,
      blockHash: H(b.hash),
      txHash: T(b.tx),
      txIndex: 0,
      logIndex: 0,
      kind: b.kind,
      owner: A(b.owner),
      recipient: b.recipient ? A(b.recipient) : null,
      amountWei: b.amount,
      nonce: b.kind === 'withdrawal' ? b.nonce! : null,
    };
    chain.events.push(ev);
  }
}

function expectState(got: Record<string, { balance: string; nonce: string }>, exp: { balances: Record<string, string>; nonces: Record<string, string> }) {
  for (const [who, bal] of Object.entries(exp.balances)) {
    expect(got[A(who)]?.balance ?? '0', `${who} balance`).toBe(bal);
    expect(got[A(who)]?.nonce ?? '0', `${who} nonce`).toBe(exp.nonces[who]);
  }
}

describe('reorg.json fixture through the real indexer', () => {
  let pool: pg.Pool;
  const ns = { chainId: 31337, contract: addr('contract:reorg-fixture') };
  let store: Store;
  let chain: FakeChain;
  let indexer: Indexer;

  beforeAll(async () => {
    pool = await freshDb();
    store = new Store(pool, ns);
    chain = new FakeChain({ number: fx.initial.block, hash: H(fx.initial.checkpoint), parentHash: H('h9'), timestamp: 1_700_000_000 });
    await store.initCheckpoint(chain.base, fx.initial.block + 1);
    indexer = new Indexer(store, chain, defaultOpts);
  });
  afterAll(async () => pool.end());

  let cursorAtA: string;

  it('branch A projects to expectedA', async () => {
    load(chain, fx.branchA);
    const outs = await drain(indexer);
    expect(outs.map((o) => o.kind)).toEqual(['committed', 'idle']);
    expectState(await balances(pool, ns), fx.expectedA);
    expect(await liability(pool, ns)).toBe(fx.expectedA.liability);

    // Take a paginated history snapshot at h13a (alice has 2 items; page size 1 -> cursor).
    const app = await api(pool, ns);
    const r = await app.inject(`/v1/accounts/${A('alice')}/history?limit=1`);
    expect(r.statusCode).toBe(200);
    expect(r.json().indexedHash).toBe(H('h13a'));
    cursorAtA = r.json().nextCursor;
    expect(cursorAtA).toBeTruthy();
    await app.close();
  });

  it(`replacing after block ${fx.replaceAfter} with branch B projects to expectedB`, async () => {
    chain.rewindTo(fx.replaceAfter);
    load(chain, fx.branchB);
    const outs = await drain(indexer);
    expect(outs[0]).toMatchObject({ kind: 'reorg', ancestor: fx.replaceAfter, depth: 2, removedEvents: 2 });
    expect(outs.at(-1)!.kind).toBe('idle');
    expectState(await balances(pool, ns), fx.expectedB);
    expect(await liability(pool, ns)).toBe(fx.expectedB.liability);
    expect(await eventCount(pool, ns)).toBe(fx.expectedB.canonicalEventCount);
  });

  it('t2 is canonical exactly once (in h13b); t3 is orphaned', async () => {
    const r = await pool.query('SELECT tx_hash, block_hash FROM events WHERE contract=$1', [ns.contract]);
    const t2 = r.rows.filter((x) => x.tx_hash === T('t2'));
    expect(t2).toHaveLength(1);
    expect(t2[0].block_hash).toBe(H('h13b'));
    expect(r.rows.some((x) => x.tx_hash === T('t3'))).toBe(false);
  });

  it('replaying branch B twice leaves state unchanged', async () => {
    const before = await balances(pool, ns);
    for (let i = 0; i < 2; i++) {
      // (a) indexer re-runs over the same chain: tip unchanged -> idle
      expect((await indexer.tick()).kind).toBe('idle');
      // (b) duplicate delivery straight into the store: same rows, ON CONFLICT -> no effect.
      await store.rollbackTo({ number: fx.replaceAfter, hash: H('h11') });
      await drain(indexer);
    }
    expect(await balances(pool, ns)).toEqual(before);
    expect(await eventCount(pool, ns)).toBe(fx.expectedB.canonicalEventCount);
  });

  it('cursor snapshot h13a now returns 409 CURSOR_REORG', async () => {
    const app = await api(pool, ns);
    const r = await app.inject(`/v1/accounts/${A('alice')}/history?limit=1&cursor=${encodeURIComponent(cursorAtA)}`);
    expect(r.statusCode).toBe(409);
    expect(r.json().code).toBe('CURSOR_REORG');
    await app.close();
  });
});
