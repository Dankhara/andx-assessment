import { IndexedPriorityQueue } from '../scheduler/IndexedPriorityQueue.js';
import { classifyRpcError, errorSummary } from '../lib/errors.js';
import { log } from '../lib/log.js';
import { BlockNotFoundError, type ChainSource } from './source.js';
import type { Store } from './store.js';
import { CheckpointMovedError, ProjectionConflictError, type Checkpoint, type FaultHook, type Header, type RetryJob } from './types.js';
import { ChainMovedError, InconsistentResponseError, assertHeaderChain, verifiedEvents } from './verify.js';

export interface IndexerOptions {
  batchBlocks: number;
  maxReorgDepth: number;
  staleLagBlocks: number;
  retryBaseMs: number;
  retryMaxMs: number;
  retryStaleAfter: number;
  headerConcurrency?: number;
  now?: () => number;
  random?: () => number;
  fault?: FaultHook;
}

/** The persistence the indexer needs; `Store` implements it, tests may substitute their own. */
export type IndexerStore = Pick<Store, 'getCheckpoint' | 'storedHashAt' | 'commitBatch' | 'rollbackTo' | 'setStatus' | 'jobs'>;


export type TickOutcome =
  | { kind: 'committed'; from: number; to: number; events: number }
  | { kind: 'idle'; head: number }
  | { kind: 'reorg'; ancestor: number; depth: number; removedEvents: number }
  | { kind: 'waiting-retry'; dueInMs: number }
  | { kind: 'retry-scheduled'; job: RetryJob }
  | { kind: 'chain-moved' }
  | { kind: 'halted'; reason: string };

/**
 * Single-writer chain indexer.
 *
 * One tick = one unit of work: either a due retry from the scheduler, or the next scan range.
 * Work is sequential because each batch must chain onto the committed checkpoint hash, so the
 * scheduler holds at most one live scan job; it is persisted in retry_jobs BEFORE being queued and
 * rebuilt from there on restart.
 */
export class Indexer {
  readonly queue = new IndexedPriorityQueue();
  private jobs = new Map<string, RetryJob>();
  private halted: string | null = null;
  private readonly now: () => number;
  private readonly random: () => number;

  constructor(
    readonly store: IndexerStore,
    readonly source: ChainSource,
    readonly opts: IndexerOptions,
  ) {
    this.now = opts.now ?? Date.now;
    this.random = opts.random ?? Math.random;
  }

  /** Rebuild in-memory scheduler state from the durable job table. */
  async recover(): Promise<number> {
    const jobs = await this.store.jobs.load();
    for (const j of jobs) {
      this.jobs.set(j.id, j);
      this.queue.upsert({ id: j.id, dueMs: j.dueMs, priority: j.priority });
    }
    if (jobs.length) log('info', 'indexer recovered retry jobs', { jobs: jobs.map((j) => ({ id: j.id, attempts: j.attempts, dueMs: j.dueMs })) });
    return jobs.length;
  }

  async tick(): Promise<TickOutcome> {
    if (this.halted) {
      await this.store.setStatus({ stale: true, staleReason: this.halted });
      return { kind: 'halted', reason: this.halted };
    }
    const cp = await this.store.getCheckpoint();
    if (!cp) throw new Error('checkpoint not initialized');

    // If a retry is pending, nothing else may run before it (it guards the next range).
    const next = this.queue.peek();
    let job: RetryJob | undefined;
    if (next) {
      const wait = next.dueMs - this.now();
      if (wait > 0) {
        await this.store.setStatus({ stale: cp.stale, staleReason: cp.staleReason }); // heartbeat
        return { kind: 'waiting-retry', dueInMs: wait };
      }
      const [due] = this.queue.popDue(this.now(), 1);
      job = this.jobs.get(due!.id);
    }

    try {
      const out = await this.step(cp);
      if (job) {
        await this.store.jobs.delete(job.id);
        this.jobs.delete(job.id);
        log('info', 'retry succeeded', { job: job.id, attempts: job.attempts });
      }
      return out;
    } catch (e) {
      if (e instanceof ChainMovedError || e instanceof CheckpointMovedError) {
        log('info', 'chain moved during scan; re-planning', { reason: (e as Error).message });
        if (job) this.queue.upsert({ id: job.id, dueMs: this.now(), priority: job.priority });
        return { kind: 'chain-moved' };
      }
      if (e instanceof ProjectionConflictError) {
        this.halted = `projection_conflict: ${e.message}`;
        log('error', 'projection conflict; halting and marking stale', { err: e.message });
        await this.store.setStatus({ stale: true, staleReason: this.halted });
        return { kind: 'halted', reason: this.halted };
      }
      return { kind: 'retry-scheduled', job: await this.scheduleRetry(cp, job, e as Error) };
    }
  }

  private async scheduleRetry(cp: Checkpoint, prev: RetryJob | undefined, err: Error): Promise<RetryJob> {
    const attempts = (prev?.attempts ?? 0) + 1;
    const backoff = Math.min(this.opts.retryMaxMs, this.opts.retryBaseMs * 2 ** (attempts - 1));
    const jitter = Math.floor(this.random() * backoff * 0.2);
    const from = cp.blockNumber + 1;
    const job: RetryJob = {
      id: prev?.id ?? `scan:${from}`,
      fromBlock: from,
      toBlock: from + this.opts.batchBlocks - 1,
      attempts,
      dueMs: this.now() + backoff + jitter,
      priority: 0,
      lastError: errorSummary(err),
    };
    // Persist first, then enqueue: a crash between the two loses nothing (recover() reloads it).
    await this.store.jobs.save(job);
    this.jobs.set(job.id, job);
    this.queue.upsert({ id: job.id, dueMs: job.dueMs, priority: job.priority });
    const stale = attempts >= this.opts.retryStaleAfter;
    // The public stale reason carries only a category; details stay in logs and retry_jobs.
    await this.store.setStatus({ stale: stale || cp.stale, staleReason: stale ? `rpc_unavailable: ${classifyRpcError(err)}` : cp.staleReason });
    log('warn', 'scan failed; retry scheduled', { job: job.id, attempts, backoffMs: backoff + jitter, err: job.lastError, stale });
    return job;
  }

  private async step(cp: Checkpoint): Promise<TickOutcome> {
    const head = await this.source.getBlockNumber();
    if (!(await this.isCanonical(cp, head))) return this.handleReorg(cp, head);
    if (head === cp.blockNumber) {
      await this.store.setStatus({ chainHead: head, stale: false, staleReason: null });
      return { kind: 'idle', head };
    }

    const from = cp.blockNumber + 1;
    const to = Math.min(head, cp.blockNumber + this.opts.batchBlocks);
    const headers = await this.fetchHeaders(from, to);
    assertHeaderChain(headers, cp.blockHash);
    const events = verifiedEvents(await this.source.getEvents(from, to), headers);

    // If the last header is unchanged, every header below it is too (hash chain), so the logs we
    // hold describe exactly the branch we are about to commit.
    const tail = await this.source.getHeader(to);
    if (tail.hash !== headers[headers.length - 1]!.hash) throw new ChainMovedError(`tail ${to} changed during scan`);

    const r = await this.store.commitBatch({ number: cp.blockNumber, hash: cp.blockHash }, headers, events, head, this.opts.fault);
    const lag = head - to;
    const stale = lag > this.opts.staleLagBlocks;
    await this.store.setStatus({ chainHead: head, stale, staleReason: stale ? `lagging ${lag} blocks behind head` : null });
    log('info', 'committed', { from, to, events: events.length, inserted: r.inserted, head, lag });
    return { kind: 'committed', from, to, events: r.inserted };
  }

  /** Is the committed checkpoint block still on the node's canonical chain? */
  private async isCanonical(cp: Checkpoint, head: number): Promise<boolean> {
    if (head < cp.blockNumber) return false;
    try {
      return (await this.source.getHeader(cp.blockNumber)).hash === cp.blockHash;
    } catch (e) {
      if (e instanceof BlockNotFoundError) return false;
      throw e;
    }
  }

  private async fetchHeaders(from: number, to: number): Promise<Header[]> {
    const out: Header[] = [];
    const conc = this.opts.headerConcurrency ?? 10;
    for (let s = from; s <= to; s += conc) {
      const nums = Array.from({ length: Math.min(conc, to - s + 1) }, (_, i) => s + i);
      const hs = await Promise.all(nums.map((n) => this.source.getHeader(n)));
      for (const h of hs) {
        if (h.number !== out.length + from) throw new InconsistentResponseError(`header number ${h.number} != requested ${out.length + from}`);
        out.push(h);
      }
    }
    return out;
  }

  /** Walk back at most maxReorgDepth blocks to a stored header that is still canonical, then roll back to it. */
  private async handleReorg(cp: Checkpoint, head: number): Promise<TickOutcome> {
    const floor = Math.max(cp.blockNumber - this.opts.maxReorgDepth, cp.deployBlock - 1);
    for (let n = Math.min(cp.blockNumber - 1, head); n >= floor; n--) {
      const stored = await this.store.storedHashAt(n);
      if (!stored) break;
      let onChain: Header;
      try {
        onChain = await this.source.getHeader(n);
      } catch (e) {
        if (e instanceof BlockNotFoundError) continue;
        throw e;
      }
      if (onChain.hash === stored) {
        const depth = cp.blockNumber - n;
        const r = await this.store.rollbackTo({ number: n, hash: stored });
        log('warn', 'reorg: rolled back to common ancestor', { from: cp.blockNumber, ancestor: n, depth, ...r });
        await this.store.setStatus({ chainHead: head, stale: false, staleReason: null });
        return { kind: 'reorg', ancestor: n, depth, removedEvents: r.removedEvents };
      }
    }
    this.halted = `deep_reorg: no common ancestor within ${this.opts.maxReorgDepth} blocks of ${cp.blockNumber}; manual recovery required`;
    log('error', 'deep reorg detected; halting', { checkpoint: cp.blockNumber, head });
    await this.store.setStatus({ chainHead: head, stale: true, staleReason: this.halted });
    return { kind: 'halted', reason: this.halted };
  }
}
