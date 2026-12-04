import type pg from 'pg';
import { migrationsComplete } from '../db/migrate.js';
import type { Namespace } from '../indexer/types.js';

export interface StalenessPolicy {
  staleLagBlocks: number;
  heartbeatStaleMs: number;
}

export interface IndexerStatus {
  source: 'live' | 'synthetic';
  indexedBlock: number;
  indexedHash: string;
  chainHead: number;
  lagBlocks: number;
  heartbeatAgeMs: number;
  stale: boolean;
  reasons: string[];
}

export interface AccountView {
  address: string;
  balanceWei: string;
  nonce: string;
  indexedBlock: number;
  indexedHash: string;
  chainHead: number;
  stale: boolean;
}

export interface HistoryItem {
  id: string;
  kind: 'deposit' | 'withdrawal';
  owner: string;
  recipient: string | null;
  amountWei: string;
  nonce: string | null;
  blockNumber: number;
  blockHash: string;
  transactionHash: string;
  transactionIndex: number;
  logIndex: number;
}

export interface Snapshot {
  block: number;
  hash: string;
}

/** Position of an event in canonical order; history pages continue strictly below it. */
export interface Position {
  blockNumber: number;
  txIndex: number;
  logIndex: number;
}

export type HistoryResult =
  | { kind: 'ok'; items: HistoryItem[]; snapshot: Snapshot; hasMore: boolean }
  | { kind: 'snapshot-reorged' }
  | { kind: 'not-indexed' };

interface CheckpointRow {
  source: 'live' | 'synthetic';
  block_number: string;
  block_hash: string;
  chain_head: string;
  stale: boolean;
  stale_reason: string | null;
  heartbeat_age_ms: string;
}

const CHECKPOINT_COLUMNS = `c.source, c.block_number, c.block_hash, c.chain_head, c.stale, c.stale_reason,
  (extract(epoch from (now() - c.heartbeat_at)) * 1000)::bigint AS heartbeat_age_ms`;

const ACCOUNT_SQL = `SELECT ${CHECKPOINT_COLUMNS}, a.balance_wei, a.nonce
  FROM checkpoints c
  LEFT JOIN accounts a ON a.chain_id = c.chain_id AND a.contract = c.contract AND a.owner = $3
 WHERE c.chain_id = $1 AND c.contract = $2`;

/** The single definition of "stale" used by every endpoint. */
export function staleness(cp: CheckpointRow, policy: StalenessPolicy): { stale: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (cp.stale) reasons.push(cp.stale_reason ?? 'indexer reported stale');
  const lag = Number(cp.chain_head) - Number(cp.block_number);
  if (lag > policy.staleLagBlocks) reasons.push(`lag ${lag} blocks > ${policy.staleLagBlocks}`);
  const age = Number(cp.heartbeat_age_ms);
  if (cp.source === 'live' && age > policy.heartbeatStaleMs) reasons.push(`indexer heartbeat ${Math.round(age / 1000)}s old`);
  return { stale: reasons.length > 0, reasons };
}

/** Read-only queries over the projection. Knows SQL; knows nothing about HTTP. */
export class ReadModel {
  constructor(
    private readonly pool: pg.Pool,
    private readonly policy: StalenessPolicy,
  ) {}

  async databaseReachable(): Promise<boolean> {
    try {
      await this.pool.query('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }

  migrations() {
    return migrationsComplete(this.pool);
  }

  async indexerStatus(ns: Namespace): Promise<IndexerStatus | null> {
    const r = await this.pool.query<CheckpointRow>(`SELECT ${CHECKPOINT_COLUMNS} FROM checkpoints c WHERE c.chain_id=$1 AND c.contract=$2`, [
      ns.chainId,
      ns.contract,
    ]);
    const cp = r.rows[0];
    if (!cp) return null;
    const s = staleness(cp, this.policy);
    return {
      source: cp.source,
      indexedBlock: Number(cp.block_number),
      indexedHash: cp.block_hash,
      chainHead: Number(cp.chain_head),
      lagBlocks: Number(cp.chain_head) - Number(cp.block_number),
      heartbeatAgeMs: Number(cp.heartbeat_age_ms),
      stale: s.stale,
      reasons: s.reasons,
    };
  }

  /** One statement, so balance/nonce and the checkpoint come from the same snapshot. */
  async account(ns: Namespace, owner: string): Promise<AccountView | null> {
    const r = await this.pool.query<CheckpointRow & { balance_wei: string | null; nonce: string | null }>({
      name: 'account',
      text: ACCOUNT_SQL,
      values: [ns.chainId, ns.contract, owner],
    });
    const row = r.rows[0];
    if (!row) return null;
    return {
      address: owner,
      balanceWei: row.balance_wei ?? '0',
      nonce: row.nonce ?? '0',
      indexedBlock: Number(row.block_number),
      indexedHash: row.block_hash,
      chainHead: Number(row.chain_head),
      stale: staleness(row, this.policy).stale,
    };
  }

  /**
   * Keyset page of an owner's events, newest first, in ONE SQL statement. PostgreSQL evaluates a
   * statement against a single snapshot, so the snapshot row and the events always agree, with one
   * round trip. A continuation is served only while its snapshot block is still canonical; events
   * rows are canonical-only, so "block_number <= snapshot" reproduces exactly that snapshot.
   */
  async historyPage(ns: Namespace, owner: string, limit: number, continuation: { snapshot: Snapshot; after: Position } | null): Promise<HistoryResult> {
    const base = [ns.chainId, ns.contract, owner, limit + 1];
    const r = continuation
      ? await this.pool.query<HistoryRow>({
          name: 'history-next',
          text: HISTORY_NEXT_SQL,
          values: [...base, continuation.snapshot.block, continuation.snapshot.hash, continuation.after.blockNumber, continuation.after.txIndex, continuation.after.logIndex],
        })
      : await this.pool.query<HistoryRow>({ name: 'history-first', text: HISTORY_FIRST_SQL, values: base });
    const first = r.rows[0];
    if (!first) return continuation ? { kind: 'snapshot-reorged' } : { kind: 'not-indexed' };
    const rows = r.rows.filter((x) => x.block_hash !== null);
    return {
      kind: 'ok',
      items: rows.slice(0, limit).map(toHistoryItem),
      snapshot: { block: Number(first.snap_number), hash: first.snap_hash },
      hasMore: rows.length > limit,
    };
  }
}

type HistoryRow = Record<string, unknown> & { snap_number: string; snap_hash: string; block_hash: string | null };

/** Events of one owner at or below the snapshot; $1 chain, $2 contract, $3 owner, $4 limit. */
const historyQuery = (snapshotSource: string, boundary: string) => `
  WITH snap AS (${snapshotSource})
  SELECT snap.number AS snap_number, snap.hash AS snap_hash, e.*
    FROM snap
    LEFT JOIN LATERAL (
      SELECT block_hash, tx_hash, log_index, block_number, tx_index, kind, owner, recipient, amount_wei, nonce
        FROM events
       WHERE chain_id = $1 AND contract = $2 AND owner = $3 AND block_number <= snap.number ${boundary}
       ORDER BY block_number DESC, tx_index DESC, log_index DESC
       LIMIT $4
    ) e ON true`;

/** First page: the snapshot is the current checkpoint. */
export const HISTORY_FIRST_SQL = historyQuery('SELECT block_number AS number, block_hash AS hash FROM checkpoints WHERE chain_id = $1 AND contract = $2', '');

/** Continuation: the snapshot must still be a stored canonical block; $5/$6 snapshot, $7..$9 boundary. */
export const HISTORY_NEXT_SQL = historyQuery(
  'SELECT number, hash FROM blocks WHERE chain_id = $1 AND contract = $2 AND number = $5 AND hash = $6',
  'AND (block_number, tx_index, log_index) < ($7, $8, $9)',
);

function toHistoryItem(x: Record<string, unknown>): HistoryItem {
  return {
    id: `${x.block_hash}:${x.tx_hash}:${x.log_index}`,
    kind: x.kind as HistoryItem['kind'],
    owner: x.owner as string,
    recipient: (x.recipient as string | null) ?? null,
    amountWei: String(x.amount_wei),
    nonce: x.nonce === null ? null : String(x.nonce),
    blockNumber: Number(x.block_number),
    blockHash: x.block_hash as string,
    transactionHash: x.tx_hash as string,
    transactionIndex: Number(x.tx_index),
    logIndex: Number(x.log_index),
  };
}
