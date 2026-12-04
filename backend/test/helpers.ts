import pg from 'pg';
import { keccak256, toHex } from 'viem';
import { migrate } from '../src/db/migrate.js';
import { BlockNotFoundError, type ChainSource } from '../src/indexer/source.js';
import { Indexer, type IndexerOptions } from '../src/indexer/indexer.js';
import { Store } from '../src/indexer/store.js';
import type { ChainEvent, Header, Namespace } from '../src/indexer/types.js';
import { buildServer } from '../src/api/server.js';

export const TEST_DB = process.env.TEST_DATABASE_URL ?? 'postgres://andx:andx-local-only@127.0.0.1:55432/andx_test';
export const TEST_RPC = process.env.TEST_RPC_URL ?? 'http://127.0.0.1:8545';

/** Fresh schema for one test file. Only ever touches the dedicated andx_test database. */
export async function freshDb(): Promise<pg.Pool> {
  if (!/\/andx_test(\?|$)/.test(TEST_DB)) throw new Error('refusing to reset a non-test database');
  const pool = new pg.Pool({ connectionString: TEST_DB, max: 10 });
  await pool.query('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;');
  await migrate(pool);
  return pool;
}

export const hex32 = (label: string) => keccak256(toHex(label)).toLowerCase();
export const addr = (label: string) => ('0x' + keccak256(toHex(`addr:${label}`)).slice(26)).toLowerCase();

export const defaultOpts: IndexerOptions = {
  batchBlocks: 50,
  maxReorgDepth: 3,
  staleLagBlocks: 5,
  retryBaseMs: 100,
  retryMaxMs: 1000,
  retryStaleAfter: 3,
  random: () => 0,
};

export async function api(pool: pg.Pool, ns: Namespace, over: Partial<Parameters<typeof buildServer>[0]> = {}) {
  return buildServer({
    pool,
    namespace: () => ns,
    cursorSecret: 'test-secret',
    rateLimitPerMin: 100000,
    staleLagBlocks: 5,
    heartbeatStaleMs: 60_000,
    ...over,
  });
}

/**
 * In-memory chain for deterministic fault injection. Blocks are keyed by height on the
 * current canonical branch; `faults` lets a test make the next calls fail or lie.
 */
export class FakeChain implements ChainSource {
  blocks: Header[] = [];
  events: ChainEvent[] = [];
  calls = 0;
  faults: Array<(method: string, args: unknown[]) => void> = [];
  logTransform: ((evs: ChainEvent[]) => ChainEvent[]) | null = null;
  headerTransform: ((h: Header) => Header) | null = null;

  constructor(base: Header) {
    this.blocks = [base];
  }

  get base() {
    return this.blocks[0]!;
  }
  get tip() {
    return this.blocks[this.blocks.length - 1]!;
  }

  private hit(method: string, args: unknown[]) {
    this.calls++;
    const f = this.faults.shift();
    if (f) f(method, args);
  }

  /** Append a block containing `evs` (positions assigned automatically). */
  mine(evs: Array<Omit<ChainEvent, 'blockNumber' | 'blockHash' | 'txIndex' | 'logIndex'> & Partial<Pick<ChainEvent, 'txIndex' | 'logIndex'>>> = [], tag = ''): Header {
    const parent = this.tip;
    const number = parent.number + 1;
    const h: Header = { number, hash: hex32(`block:${number}:${tag}:${parent.hash}`), parentHash: parent.hash, timestamp: 1_700_000_000 + number };
    this.blocks.push(h);
    evs.forEach((e, i) => this.events.push({ ...e, blockNumber: number, blockHash: h.hash, txIndex: e.txIndex ?? i, logIndex: e.logIndex ?? i }));
    return h;
  }

  /** Drop blocks above `height` (and their events): the start of a reorg. */
  rewindTo(height: number) {
    this.blocks = this.blocks.filter((b) => b.number <= height);
    const keep = new Set(this.blocks.map((b) => b.hash));
    this.events = this.events.filter((e) => keep.has(e.blockHash));
  }

  async getBlockNumber() {
    this.hit('getBlockNumber', []);
    return this.tip.number;
  }
  async getHeader(n: number) {
    this.hit('getHeader', [n]);
    const b = this.blocks.find((x) => x.number === n);
    if (!b) throw new BlockNotFoundError(`block ${n}`);
    return this.headerTransform ? this.headerTransform({ ...b }) : { ...b };
  }
  async getEvents(from: number, to: number) {
    this.hit('getEvents', [from, to]);
    const evs = this.events.filter((e) => e.blockNumber >= from && e.blockNumber <= to).map((e) => ({ ...e }));
    return this.logTransform ? this.logTransform(evs) : evs;
  }
}

export const deposit = (owner: string, amountWei: string, txLabel: string) => ({
  kind: 'deposit' as const,
  owner,
  recipient: null,
  amountWei,
  nonce: null,
  txHash: hex32(`tx:${txLabel}`),
});

export const withdrawal = (owner: string, recipient: string, amountWei: string, nonce: string, txLabel: string) => ({
  kind: 'withdrawal' as const,
  owner,
  recipient,
  amountWei,
  nonce,
  txHash: hex32(`tx:${txLabel}`),
});

export async function setupFake(pool: pg.Pool, contractLabel: string, opts: Partial<IndexerOptions> = {}) {
  const ns: Namespace = { chainId: 31337, contract: addr(`contract:${contractLabel}`) };
  const store = new Store(pool, ns);
  const chain = new FakeChain({ number: 10, hash: hex32(`base:${contractLabel}`), parentHash: hex32('genesis'), timestamp: 1_700_000_000 });
  await store.initCheckpoint(chain.base, 11);
  const indexer = new Indexer(store, chain, { ...defaultOpts, ...opts });
  return { ns, store, chain, indexer };
}

export async function balances(pool: pg.Pool, ns: Namespace) {
  const r = await pool.query('SELECT owner, balance_wei::text AS b, nonce::text AS n FROM accounts WHERE chain_id=$1 AND contract=$2', [ns.chainId, ns.contract]);
  return Object.fromEntries(r.rows.map((x) => [x.owner, { balance: x.b, nonce: x.n }]));
}

export async function liability(pool: pg.Pool, ns: Namespace): Promise<string> {
  const r = await pool.query('SELECT COALESCE(sum(balance_wei),0)::text AS s FROM accounts WHERE chain_id=$1 AND contract=$2', [ns.chainId, ns.contract]);
  return r.rows[0].s;
}

export async function eventCount(pool: pg.Pool, ns: Namespace): Promise<number> {
  const r = await pool.query('SELECT count(*)::int AS n FROM events WHERE chain_id=$1 AND contract=$2', [ns.chainId, ns.contract]);
  return r.rows[0].n;
}

/** Run ticks until the indexer is idle (or a limit is hit). */
export async function drain(indexer: Indexer, max = 50) {
  const outs = [];
  for (let i = 0; i < max; i++) {
    const o = await indexer.tick();
    outs.push(o);
    if (o.kind === 'idle' || o.kind === 'halted' || o.kind === 'waiting-retry' || o.kind === 'retry-scheduled') break;
  }
  return outs;
}

// ---------- real anvil helpers ----------
export async function rpc<T = unknown>(method: string, params: unknown[] = []): Promise<T> {
  const r = await fetch(TEST_RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const j = (await r.json()) as { result?: T; error?: { message: string } };
  if (j.error) throw new Error(`${method}: ${j.error.message}`);
  return j.result as T;
}
