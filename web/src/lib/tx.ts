import type { Hex } from 'viem';
import type { Receipt } from '../services/wallet';

export type TxPhase = 'idle' | 'awaiting-wallet' | 'pending' | 'reconciling' | 'done' | 'failed';

export interface TxState {
  phase: TxPhase;
  hash?: Hex;
  receipt?: Receipt;
  message?: string;
}

export const IDLE_TX: TxState = { phase: 'idle' };

const BUSY: ReadonlySet<TxPhase> = new Set(['awaiting-wallet', 'pending', 'reconciling']);
export const isBusy = (s: TxState) => BUSY.has(s.phase);
export const isFinished = (s: TxState) => s.phase === 'done' || s.phase === 'failed';

export const confirmations = (receipt: Receipt | undefined, chainHead: number | undefined) =>
  receipt && chainHead !== undefined ? Math.max(0, chainHead - receipt.blockNumber + 1) : 0;
