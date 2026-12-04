import type { TxState } from '../lib/tx';

const SAFE_CONFIRMATIONS = 4;

export function TxStatus({ tx, confirmations }: { tx: TxState; confirmations: number }) {
  if (tx.phase === 'idle') return null;
  return (
    <div className="tx" data-testid="tx-status" data-phase={tx.phase}>
      {tx.phase === 'awaiting-wallet' && <p>Confirm in your wallet…</p>}
      {tx.phase === 'pending' && (
        <p>
          Pending: <code>{tx.hash}</code> (not yet mined; a hash alone is not success)
        </p>
      )}
      {tx.phase === 'reconciling' && <p>Mined in block {tx.receipt?.blockNumber}. Waiting for the indexer to reflect it…</p>}
      {tx.phase === 'done' && (
        <p className="ok">
          Included in block {tx.receipt?.blockNumber} and indexed · {confirmations} confirmation{confirmations === 1 ? '' : 's'}. Local chain: the
          indexer handles reorgs up to 3 blocks, so treat this as final only after ≥{SAFE_CONFIRMATIONS} confirmations.
        </p>
      )}
      {tx.phase === 'failed' && (
        <p className="err" role="alert">
          {tx.message}
        </p>
      )}
    </div>
  );
}
