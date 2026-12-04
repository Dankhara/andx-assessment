import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type pg from 'pg';
import { Indexer } from '../src/indexer/indexer.js';
import type { FaultStage } from '../src/indexer/types.js';
import { setupFake, freshDb, addr, deposit, withdrawal, balances, eventCount, drain, api, defaultOpts } from './helpers.js';

const alice = addr('alice');
const bob = addr('bob');

describe('indexer under adversarial / failure conditions', () => {
  let pool: pg.Pool;
  beforeAll(async () => {
    pool = await freshDb();
  });
  afterAll(async () => pool.end());

  it('duplicate deliveries in one response are applied once', async () => {
    const { ns, chain, indexer } = await setupFake(pool, 'dup');
    chain.mine([deposit(alice, '100', 'd1')]);
    chain.logTransform = (evs) => [...evs, ...evs, ...evs];
    await drain(indexer);
    expect((await balances(pool, ns))[alice]).toEqual({ balance: '100', nonce: '0' });
    expect(await eventCount(pool, ns)).toBe(1);
  });

  it('conflicting duplicate (same identity, different amount) is rejected and retried', async () => {
    const { ns, chain, indexer } = await setupFake(pool, 'dup-conflict');
    chain.mine([deposit(alice, '100', 'd1')]);
    chain.logTransform = (evs) => [...evs, ...evs.map((e) => ({ ...e, amountWei: '999' }))];
    const out = await indexer.tick();
    expect(out.kind).toBe('retry-scheduled');
    expect(await eventCount(pool, ns)).toBe(0);
  });

  it('out-of-order fetched results are applied in chain order', async () => {
    const { ns, chain, indexer } = await setupFake(pool, 'ooo');
    // Withdrawal in a later block depends on the deposit: applying in received order would fail.
    chain.mine([deposit(alice, '1000', 'd1')]);
    chain.mine([deposit(bob, '5', 'd2'), withdrawal(alice, bob, '300', '0', 'w1')]);
    chain.mine([withdrawal(alice, bob, '200', '1', 'w2')]);
    chain.logTransform = (evs) => [...evs].reverse();
    const outs = await drain(indexer);
    expect(outs[0]).toMatchObject({ kind: 'committed', events: 4 });
    expect((await balances(pool, ns))[alice]).toEqual({ balance: '500', nonce: '2' });
  });

  it('RPC timeout and 429 go through the scheduler with durable, bounded retries; restart resumes them', async () => {
    let now = 1_000_000;
    const { ns, store, chain, indexer } = await setupFake(pool, 'rpc', { now: () => now });
    chain.mine([deposit(alice, '7', 'd1')]);
    const timeout = () => {
      throw new Error('The request took too long to respond.\n\nURL: http://anvil:8545\nRequest body: {"method":"eth_getBlockByNumber"}');
    };
    const tooMany = () => {
      throw Object.assign(new Error('HTTP request failed. Status: 429 Too Many Requests'), { status: 429 });
    };
    chain.faults.push(timeout);
    let out = await indexer.tick();
    expect(out).toMatchObject({ kind: 'retry-scheduled', job: { id: 'scan:11', attempts: 1 } });
    expect(indexer.queue.size()).toBe(1);
    // persisted before being queued
    expect(await store.jobs.load()).toMatchObject([{ id: 'scan:11', attempts: 1, dueMs: now + 100 }]);
    // not due yet -> no RPC call is made
    const callsBefore = chain.calls;
    expect((await indexer.tick()).kind).toBe('waiting-retry');
    expect(chain.calls).toBe(callsBefore);

    now += 100;
    chain.faults.push(tooMany);
    out = await indexer.tick();
    expect(out).toMatchObject({ kind: 'retry-scheduled', job: { attempts: 2, dueMs: now + 200 } }); // exponential
    now += 200;
    chain.faults.push(timeout);
    out = await indexer.tick();
    expect(out).toMatchObject({ kind: 'retry-scheduled', job: { attempts: 3 } });
    // after retryStaleAfter attempts the API must report stale, with a reason
    const app = await api(pool, ns);
    expect((await app.inject(`/v1/accounts/${alice}`)).json().stale).toBe(true);
    const reasons = (await app.inject('/health')).json().indexer.reasons.join(' ');
    expect(reasons).toMatch(/rpc_unavailable: timeout/);
    expect(reasons).not.toMatch(/anvil|http|Request body/); // internal details never reach public endpoints

    // "restart": a brand-new indexer process rebuilds its queue from the DB
    const restarted = new Indexer(store, chain, { ...defaultOpts, now: () => now });
    expect(await restarted.recover()).toBe(1);
    expect(restarted.queue.peek()).toMatchObject({ id: 'scan:11' });
    now += 10_000;
    const outs = await drain(restarted);
    expect(outs.map((o) => o.kind)).toEqual(['committed', 'idle']);
    expect(await store.jobs.load()).toEqual([]);
    expect((await balances(pool, ns))[alice]?.balance).toBe('7');
    expect((await app.inject(`/v1/accounts/${alice}`)).json().stale).toBe(false);
    await app.close();
  });

  it('retry backoff is capped (bounded)', async () => {
    let now = 0;
    const { chain, indexer } = await setupFake(pool, 'cap', { now: () => now });
    chain.mine([]);
    let last = 0;
    for (let i = 0; i < 8; i++) {
      chain.faults.push(() => {
        throw new Error('ECONNREFUSED');
      });
      const o = await indexer.tick();
      if (o.kind === 'retry-scheduled') {
        last = o.job.dueMs - now;
        now = o.job.dueMs;
      }
    }
    expect(last).toBe(1000); // retryMaxMs
  });

  it('log whose blockHash differs from the fetched header is rejected (no commit)', async () => {
    const { ns, store, chain, indexer } = await setupFake(pool, 'inconsistent');
    chain.mine([deposit(alice, '50', 'd1')]);
    chain.logTransform = (evs) => evs.map((e) => ({ ...e, blockHash: '0x' + 'ab'.repeat(32) }));
    const out = await indexer.tick();
    expect(out.kind).toBe('retry-scheduled');
    if (out.kind === 'retry-scheduled') expect(out.job.lastError).toMatch(/blockHash/);
    expect(await eventCount(pool, ns)).toBe(0);
    expect((await store.getCheckpoint())!.blockNumber).toBe(10);
  });

  it('header range with a broken parent link is not committed', async () => {
    const { ns, store, chain, indexer } = await setupFake(pool, 'parent');
    chain.mine([deposit(alice, '1', 'd1')]);
    chain.mine([deposit(alice, '2', 'd2')]);
    chain.headerTransform = (h) => (h.number === 12 ? { ...h, parentHash: '0x' + '11'.repeat(32) } : h);
    const out = await indexer.tick();
    expect(out.kind).toBe('chain-moved');
    expect(await eventCount(pool, ns)).toBe(0);
    expect((await store.getCheckpoint())!.blockNumber).toBe(10);
    chain.headerTransform = null;
    await drain(indexer);
    expect((await balances(pool, ns))[alice]?.balance).toBe('3');
  });

  for (const stage of ['afterBlocks', 'afterEvents', 'afterProjection', 'beforeCheckpoint'] as FaultStage[]) {
    it(`crash inside the commit (${stage}) leaves no partial state; restart applies exactly once`, async () => {
      const { ns, store, chain } = await setupFake(pool, `crash-${stage}`);
      chain.mine([deposit(alice, '1000', 'd1')]);
      chain.mine([withdrawal(alice, bob, '400', '0', 'w1')]);
      const crashing = new Indexer(store, chain, {
        ...defaultOpts,
        fault: (s) => {
          if (s === stage) throw new Error(`simulated crash at ${s}`);
        },
      });
      await crashing.tick();
      expect(await eventCount(pool, ns)).toBe(0);
      expect(await balances(pool, ns)).toEqual({});
      expect((await store.getCheckpoint())!.blockNumber).toBe(10);
      // new process, same DB
      const fresh = new Indexer(store, chain, { ...defaultOpts, now: () => Date.now() + 60_000 });
      await fresh.recover();
      await drain(fresh);
      expect((await balances(pool, ns))[alice]).toEqual({ balance: '600', nonce: '1' });
      expect(await eventCount(pool, ns)).toBe(2);
      const cp = await store.getCheckpoint();
      expect(cp!.blockNumber).toBe(12);
      expect(cp!.blockHash).toBe(chain.tip.hash);
    });
  }

  it('reorg depth 1..3 recovers; depth 4 halts and marks stale (no partial repair)', async () => {
    for (const depth of [1, 2, 3, 4]) {
      const { ns, store, chain, indexer } = await setupFake(pool, `depth-${depth}`);
      chain.mine([deposit(alice, '1000', 'base')]);
      for (let i = 0; i < 4; i++) chain.mine([deposit(alice, '1', `a${i}`)]);
      await drain(indexer);
      const forkPoint = chain.tip.number - depth;
      chain.rewindTo(forkPoint);
      for (let i = 0; i < depth; i++) chain.mine([deposit(bob, '9', `b${depth}-${i}`)], `B${depth}`);
      const outs = await drain(indexer);
      if (depth <= 3) {
        expect(outs[0]).toMatchObject({ kind: 'reorg', ancestor: forkPoint, depth });
        const b = await balances(pool, ns);
        expect(b[alice]?.balance).toBe(String(1000 + 4 - depth));
        expect(b[bob]?.balance).toBe(String(9 * depth));
        expect((await store.getCheckpoint())!.blockHash).toBe(chain.tip.hash);
      } else {
        expect(outs[0]!.kind).toBe('halted');
        const cp = await store.getCheckpoint();
        expect(cp!.stale).toBe(true);
        expect(cp!.staleReason).toMatch(/deep_reorg/);
        // previous consistent snapshot is still served, labelled stale
        const app = await api(pool, ns);
        const r = (await app.inject(`/v1/accounts/${alice}`)).json();
        expect(r).toMatchObject({ balanceWei: '1004', stale: true });
        await app.close();
      }
    }
  });

  it('lag > 5 blocks is reported stale until caught up', async () => {
    const { ns, chain, indexer } = await setupFake(pool, 'lag', { batchBlocks: 2 });
    for (let i = 0; i < 10; i++) chain.mine([]);
    const app = await api(pool, ns);
    await indexer.tick(); // commits 11..12, head 20 -> lag 8
    expect((await app.inject(`/v1/accounts/${alice}`)).json()).toMatchObject({ indexedBlock: 12, chainHead: 20, stale: true });
    await drain(indexer);
    expect((await app.inject(`/v1/accounts/${alice}`)).json()).toMatchObject({ indexedBlock: 20, stale: false });
    await app.close();
  });

  it('a second writer cannot commit over the first (checkpoint fencing)', async () => {
    const { ns, store, chain, indexer } = await setupFake(pool, 'fence');
    chain.mine([deposit(alice, '5', 'd1')]);
    const cp = (await store.getCheckpoint())!;
    await drain(indexer); // writer 1 commits block 11
    // writer 2 planned against the old checkpoint
    await expect(store.commitBatch({ number: cp.blockNumber, hash: cp.blockHash }, [chain.blocks[1]!], [], 11)).rejects.toThrow(/checkpoint is/);
    expect((await balances(pool, ns))[alice]?.balance).toBe('5');
  });

  it('DB uniqueness: one canonical withdrawal per (owner, nonce)', async () => {
    const { ns, chain, indexer } = await setupFake(pool, 'uniq');
    chain.mine([deposit(alice, '100', 'd1')]);
    chain.mine([withdrawal(alice, bob, '10', '0', 'w1')]);
    chain.mine([withdrawal(alice, bob, '10', '0', 'w1-dup-nonce')]); // impossible on a real chain
    const outs = await drain(indexer);
    expect(outs.at(-1)!.kind).toBe('halted'); // projection conflict detected, not silently applied
    // the whole batch (deposit included) rolled back atomically; nothing half-applied
    expect(await balances(pool, ns)).toEqual({});
    expect(await eventCount(pool, ns)).toBe(0);
  });
});
