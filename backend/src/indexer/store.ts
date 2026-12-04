import type pg from 'pg';
import { withTx } from '../db/pool.js';
import { applyEvent } from './projection.js';
import { RetryJobRepository } from './retryJobRepository.js';
import { CheckpointMovedError, ProjectionConflictError, comparePosition, type ChainEvent, type Checkpoint, type FaultHook, type Header, type Namespace } from './types.js';

/** Persistence for one namespace: stored headers, events, projection and checkpoint, plus its retry jobs. */
export class Store {
  readonly jobs: RetryJobRepository;

  constructor(
    readonly pool: pg.Pool,
    readonly ns: Namespace,
  ) {
    this.jobs = new RetryJobRepository(pool, ns);
  }

  async getCheckpoint(c: pg.Pool | pg.PoolClient = this.pool, forUpdate = false): Promise<Checkpoint | null> {
    const r = await c.query(
      `SELECT source, deploy_block, block_number, block_hash, chain_head, stale, stale_reason, heartbeat_at
         FROM checkpoints WHERE chain_id=$1 AND contract=$2 ${forUpdate ? 'FOR UPDATE' : ''}`,
      [this.ns.chainId, this.ns.contract],
    );
    const x = r.rows[0];
    if (!x) return null;
    return {
      source: x.source,
      deployBlock: Number(x.deploy_block),
      blockNumber: Number(x.block_number),
      blockHash: x.block_hash,
      chainHead: Number(x.chain_head),
      stale: x.stale,
      staleReason: x.stale_reason,
      heartbeatAt: x.heartbeat_at,
    };
  }

  /** Creates the checkpoint at the block BEFORE deployment (its header is the base of the stored chain). Idempotent. */
  async initCheckpoint(base: Header, deployBlock: number, source: 'live' | 'synthetic' = 'live'): Promise<void> {
    await withTx(this.pool, async (c) => {
      await c.query(
        `INSERT INTO blocks(chain_id, contract, number, hash, parent_hash, timestamp) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT DO NOTHING`,
        [this.ns.chainId, this.ns.contract, base.number, base.hash, base.parentHash, base.timestamp],
      );
      await c.query(
        `INSERT INTO checkpoints(chain_id, contract, source, deploy_block, block_number, block_hash, chain_head)
         VALUES ($1,$2,$3,$4,$5,$6,$5) ON CONFLICT DO NOTHING`,
        [this.ns.chainId, this.ns.contract, source, deployBlock, base.number, base.hash],
      );
    });
  }

  async storedHashAt(n: number): Promise<string | null> {
    const r = await this.pool.query('SELECT hash FROM blocks WHERE chain_id=$1 AND contract=$2 AND number=$3', [
      this.ns.chainId,
      this.ns.contract,
      n,
    ]);
    return r.rows[0]?.hash ?? null;
  }

  /**
   * Atomically persists a contiguous run of canonical headers, their events, the projection and the
   * checkpoint. Either all of it is visible or none of it is.
   *  - Fencing: the checkpoint row is locked FOR UPDATE and must still equal `prev`.
   *  - Idempotency: events use ON CONFLICT DO NOTHING; only rows actually inserted touch the projection,
   *    so re-delivering a batch has no effect.
   */
  async commitBatch(prev: { number: number; hash: string }, headers: Header[], events: ChainEvent[], chainHead: number, fault?: FaultHook): Promise<{ inserted: number }> {
    if (headers.length === 0) throw new Error('empty batch');
    return withTx(this.pool, async (c) => {
      const cp = await this.getCheckpoint(c, true);
      if (!cp) throw new Error('checkpoint missing');
      if (cp.blockNumber !== prev.number || cp.blockHash !== prev.hash) {
        throw new CheckpointMovedError(`checkpoint is ${cp.blockNumber}/${cp.blockHash}, expected ${prev.number}/${prev.hash}`);
      }
      // Contiguity is re-checked here so a bad caller cannot commit a gap or a fork.
      let p = prev;
      for (const h of headers) {
        if (h.number !== p.number + 1 || h.parentHash !== p.hash) throw new Error(`non-contiguous header ${h.number}`);
        p = h;
      }
      const hashes = new Map(headers.map((h) => [h.number, h.hash]));
      for (const e of events) {
        if (hashes.get(e.blockNumber) !== e.blockHash) throw new Error(`event ${e.txHash}:${e.logIndex} not in committed headers`);
      }

      await c.query(
        `INSERT INTO blocks(chain_id, contract, number, hash, parent_hash, timestamp)
         SELECT $1, $2, * FROM unnest($3::bigint[], $4::text[], $5::text[], $6::bigint[])`,
        [
          this.ns.chainId,
          this.ns.contract,
          headers.map((h) => h.number),
          headers.map((h) => h.hash),
          headers.map((h) => h.parentHash),
          headers.map((h) => h.timestamp),
        ],
      );
      await fault?.('afterBlocks');

      const ordered = [...events].sort(comparePosition);
      let inserted = 0;
      for (const e of ordered) {
        const r = await c.query(
          `INSERT INTO events(chain_id, contract, block_hash, tx_hash, log_index, block_number, tx_index, kind, owner, recipient, amount_wei, nonce)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
           ON CONFLICT (chain_id, contract, block_hash, tx_hash, log_index) DO NOTHING RETURNING 1`,
          [this.ns.chainId, this.ns.contract, e.blockHash, e.txHash, e.logIndex, e.blockNumber, e.txIndex, e.kind, e.owner, e.recipient, e.amountWei, e.nonce],
        ).catch((err: { code?: string; constraint?: string }) => {
          // Only the event identity is an idempotent duplicate. A second canonical withdrawal for
          // the same (owner, nonce) is a contradiction and must stop the indexer.
          if (err.code === '23505' && err.constraint === 'events_owner_nonce_unique') {
            throw new ProjectionConflictError(`second canonical withdrawal for ${e.owner} nonce ${e.nonce}`);
          }
          throw err;
        });
        if (r.rowCount === 0) continue; // duplicate delivery: no projection effect
        inserted++;
        if (inserted === 1) await fault?.('afterEvents');
        await applyEvent(c, this.ns, e, +1);
      }
      await fault?.('afterProjection');
      await fault?.('beforeCheckpoint');
      const last = headers[headers.length - 1]!;
      await c.query(
        `UPDATE checkpoints SET block_number=$3, block_hash=$4, chain_head=GREATEST(chain_head,$5),
                heartbeat_at=now(), updated_at=now()
          WHERE chain_id=$1 AND contract=$2`,
        [this.ns.chainId, this.ns.contract, last.number, last.hash, chainHead],
      );
      return { inserted };
    });
  }

  /** Undo every event above `ancestor`, drop their headers and move the checkpoint back, atomically. */
  async rollbackTo(ancestor: { number: number; hash: string }): Promise<{ removedEvents: number; removedBlocks: number }> {
    return withTx(this.pool, async (c) => {
      const cp = await this.getCheckpoint(c, true);
      if (!cp) throw new Error('checkpoint missing');
      const anc = await c.query('SELECT hash FROM blocks WHERE chain_id=$1 AND contract=$2 AND number=$3', [this.ns.chainId, this.ns.contract, ancestor.number]);
      if (anc.rows[0]?.hash !== ancestor.hash) throw new Error(`ancestor ${ancestor.number} not stored with that hash`);
      const ev = await c.query(
        `SELECT block_hash, tx_hash, log_index, block_number, tx_index, kind, owner, recipient, amount_wei, nonce
           FROM events WHERE chain_id=$1 AND contract=$2 AND block_number > $3
          ORDER BY block_number DESC, tx_index DESC, log_index DESC`,
        [this.ns.chainId, this.ns.contract, ancestor.number],
      );
      for (const x of ev.rows) {
        await applyEvent(c, this.ns, rowToEvent(x), -1); // reverse order = exact inverse
      }
      await c.query('DELETE FROM events WHERE chain_id=$1 AND contract=$2 AND block_number > $3', [this.ns.chainId, this.ns.contract, ancestor.number]);
      const b = await c.query('DELETE FROM blocks WHERE chain_id=$1 AND contract=$2 AND number > $3', [this.ns.chainId, this.ns.contract, ancestor.number]);
      await c.query(
        `UPDATE checkpoints SET block_number=$3, block_hash=$4, heartbeat_at=now(), updated_at=now() WHERE chain_id=$1 AND contract=$2`,
        [this.ns.chainId, this.ns.contract, ancestor.number, ancestor.hash],
      );
      return { removedEvents: ev.rowCount ?? 0, removedBlocks: b.rowCount ?? 0 };
    });
  }

  async setStatus(s: { chainHead?: number; stale: boolean; staleReason: string | null }): Promise<void> {
    await this.pool.query(
      `UPDATE checkpoints SET chain_head = COALESCE($3, chain_head), stale=$4, stale_reason=$5, heartbeat_at=now()
        WHERE chain_id=$1 AND contract=$2`,
      [this.ns.chainId, this.ns.contract, s.chainHead ?? null, s.stale, s.staleReason],
    );
  }

}

export function rowToEvent(x: Record<string, unknown>): ChainEvent {
  return {
    blockHash: x.block_hash as string,
    txHash: x.tx_hash as string,
    logIndex: Number(x.log_index),
    blockNumber: Number(x.block_number),
    txIndex: Number(x.tx_index),
    kind: x.kind as ChainEvent['kind'],
    owner: x.owner as string,
    recipient: (x.recipient as string | null) ?? null,
    amountWei: String(x.amount_wei),
    nonce: x.nonce === null ? null : String(x.nonce),
  };
}
