import { useState } from 'react';
import { isAbortError } from '../lib/abort';
import { IDLE_TX, type TxState } from '../lib/tx';
import { parseEthAmount } from '../lib/validation';
import { isUserRejection } from '../services/eip1193';
import { revertReason } from '../services/wallet';
import { useSession } from '../session/SessionContext';
import { useTransactionTracker } from './useTransactionTracker';
import { useUnmountSignal } from './useUnmountSignal';

export function useDeposit() {
  const { wallet, owner, vault } = useSession();
  const track = useTransactionTracker();
  const signal = useUnmountSignal();
  const [tx, setTx] = useState<TxState>(IDLE_TX);

  async function deposit(amountText: string) {
    const amount = parseEthAmount(amountText);
    if (amount === null) {
      setTx({ phase: 'failed', message: 'Enter an amount greater than 0 (max 18 decimals).' });
      return;
    }
    const s = signal();
    setTx({ phase: 'awaiting-wallet' });
    try {
      const hash = await wallet.sendDeposit(owner, vault, amount);
      s.throwIfAborted();
      await track(hash, s, setTx, {
        reverted: 'Transaction reverted on-chain. No funds were credited.',
        notIndexed: 'Mined, but the indexer has not caught up yet (see status above).',
      });
    } catch (e) {
      if (isAbortError(e) || s.aborted) return;
      setTx({ phase: 'failed', message: isUserRejection(e) ? 'Transaction rejected in the wallet.' : revertReason(e) });
    }
  }

  return { tx, deposit };
}
