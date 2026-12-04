export interface Namespace {
  chainId: number;
  contract: string; // lowercase
}

export interface Header {
  number: number;
  hash: string;
  parentHash: string;
  timestamp: number;
}

export interface ChainEvent {
  blockNumber: number;
  blockHash: string;
  txHash: string;
  txIndex: number;
  logIndex: number;
  kind: 'deposit' | 'withdrawal';
  owner: string;
  recipient: string | null;
  amountWei: string; // decimal string
  nonce: string | null; // decimal string
}

export interface Checkpoint {
  source: 'live' | 'synthetic';
  deployBlock: number;
  blockNumber: number;
  blockHash: string;
  chainHead: number;
  stale: boolean;
  staleReason: string | null;
  heartbeatAt: Date;
}

/** Raised when a projected state transition contradicts the stored projection. Never silently ignored. */
export class ProjectionConflictError extends Error {}
/** Raised when the checkpoint moved under us (fencing for a second writer or a stale plan). */
export class CheckpointMovedError extends Error {}

export type FaultStage = 'afterBlocks' | 'afterEvents' | 'afterProjection' | 'beforeCheckpoint';
export type FaultHook = (stage: FaultStage) => void | Promise<void>;

export const comparePosition = (a: ChainEvent, b: ChainEvent) =>
  a.blockNumber - b.blockNumber || a.txIndex - b.txIndex || a.logIndex - b.logIndex;

export interface RetryJob {
  id: string;
  fromBlock: number;
  toBlock: number;
  attempts: number;
  dueMs: number;
  priority: number;
  lastError: string | null;
}
