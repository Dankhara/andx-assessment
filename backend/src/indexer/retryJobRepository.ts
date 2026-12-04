import type pg from 'pg';
import type { Namespace, RetryJob } from './types.js';

/** Durable retry jobs: the source of truth the in-memory scheduler is rebuilt from after a restart. */
export class RetryJobRepository {
  constructor(
    private readonly pool: pg.Pool,
    private readonly ns: Namespace,
  ) {}

  async save(j: RetryJob): Promise<void> {
    await this.pool.query(
      `INSERT INTO retry_jobs(id, chain_id, contract, from_block, to_block, attempts, due_ms, priority, last_error)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (chain_id, contract, id) DO UPDATE SET from_block=EXCLUDED.from_block, to_block=EXCLUDED.to_block, attempts=EXCLUDED.attempts,
         due_ms=EXCLUDED.due_ms, priority=EXCLUDED.priority, last_error=EXCLUDED.last_error, updated_at=now()`,
      [j.id, this.ns.chainId, this.ns.contract, j.fromBlock, j.toBlock, j.attempts, j.dueMs, j.priority, j.lastError],
    );
  }

  async delete(id: string): Promise<void> {
    await this.pool.query('DELETE FROM retry_jobs WHERE chain_id=$1 AND contract=$2 AND id=$3', [this.ns.chainId, this.ns.contract, id]);
  }

  async load(): Promise<RetryJob[]> {
    const r = await this.pool.query(
      'SELECT id, from_block, to_block, attempts, due_ms, priority, last_error FROM retry_jobs WHERE chain_id=$1 AND contract=$2',
      [this.ns.chainId, this.ns.contract],
    );
    return r.rows.map((x) => ({
      id: x.id,
      fromBlock: Number(x.from_block),
      toBlock: Number(x.to_block),
      attempts: x.attempts,
      dueMs: Number(x.due_ms),
      priority: x.priority,
      lastError: x.last_error,
    }));
  }
}
