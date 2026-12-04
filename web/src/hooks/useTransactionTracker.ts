import { useCallback } from 'react';
import type { Hex } from 'viem';
import type { TxState } from '../lib/tx';
import { waitUntilIndexed } from '../services/reconcile';
import { useSession } from '../session/SessionContext';

export interface TrackMessages {
  reverted: string;
  notIndexed: string;
}

/**
 * Follows a submitted transaction: pending -> mined -> indexed by the API. A hash alone is never
 * success, and neither is a receipt: "done" requires the API to show the transaction.
 * Throws AbortError if `signal` aborts.
 */
export function useTransactionTracker() {
  const { api, wallet, owner, reconcileTimeoutMs, refresh } = useSession();
  return useCallback(
    async (hash: Hex, signal: AbortSignal, update: (s: TxState) => void, messages: TrackMessages) => {
      update({ phase: 'pending', hash });
      const receipt = await wallet.waitReceipt(hash, signal);
      signal.throwIfAborted();
      if (receipt.status !== 'success') {
        update({ phase: 'failed', hash, receipt, message: messages.reverted });
        return;
      }
      update({ phase: 'reconciling', hash, receipt });
      const result = await waitUntilIndexed(api, owner, receipt, signal, reconcileTimeoutMs);
      if (result === 'indexed') await refresh();
      signal.throwIfAborted();
      update(result === 'indexed' ? { phase: 'done', hash, receipt } : { phase: 'failed', hash, receipt, message: messages.notIndexed });
    },
    [api, wallet, owner, reconcileTimeoutMs, refresh],
  );
}
