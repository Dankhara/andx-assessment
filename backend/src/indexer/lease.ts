import type pg from 'pg';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Namespace } from './types.js';

/** 64-bit advisory lock key derived from the namespace (stable across processes). */
export function leaseKey(ns: Namespace): string {
  let h = 1469598103934665603n; // FNV-1a 64
  for (const ch of `${ns.chainId}:${ns.contract}`) {
    h ^= BigInt(ch.charCodeAt(0));
    h = (h * 1099511628211n) & 0xffffffffffffffffn;
  }
  return BigInt.asIntN(64, h).toString();
}

export interface WriterLease {
  assertHeld(): void;
  release(): Promise<void>;
}

/**
 * Blocks until this process owns the indexer for `ns`. Uses a dedicated connection holding a
 * session advisory lock. commitBatch() additionally fences on the checkpoint value, so even a
 * writer that lost its session cannot commit on top of someone else's progress.
 */
export async function acquireWriterLease(pool: pg.Pool, ns: Namespace, info: (m: string) => void): Promise<WriterLease> {
  const key = leaseKey(ns);
  const client = await pool.connect();
  let lost = false;
  client.on('error', () => {
    lost = true;
  });
  for (;;) {
    const r = await client.query<{ ok: boolean }>('SELECT pg_try_advisory_lock($1::bigint) AS ok', [key]);
    if (r.rows[0]?.ok) break;
    info('another indexer holds the writer lease; standing by');
    await sleep(3000);
  }
  info('writer lease acquired');
  return {
    assertHeld() {
      if (lost) throw new Error('writer lease connection lost');
    },
    async release() {
      await client.query('SELECT pg_advisory_unlock($1::bigint)', [key]).catch(() => {});
      client.release();
    },
  };
}
