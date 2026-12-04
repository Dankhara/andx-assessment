import { useState } from 'react';
import { useDeposit } from '../hooks/useDeposit';
import { confirmations, isBusy } from '../lib/tx';
import { useSession } from '../session/SessionContext';
import { TxStatus } from './TxStatus';

export function DepositSection() {
  const { indexed } = useSession();
  const { tx, deposit } = useDeposit();
  const [amount, setAmount] = useState('0.1');
  const busy = isBusy(tx);
  return (
    <section aria-label="deposit">
      <h2>Deposit</h2>
      <div className="row">
        <input aria-label="deposit amount" value={amount} onChange={(e) => setAmount(e.target.value)} disabled={busy} />
        <span>ETH</span>
        <button onClick={() => void deposit(amount)} disabled={busy}>
          Deposit
        </button>
      </div>
      <TxStatus tx={tx} confirmations={confirmations(tx.receipt, indexed?.chainHead)} />
    </section>
  );
}
