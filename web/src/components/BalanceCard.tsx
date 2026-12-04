import { formatEth } from '../lib/format';
import type { Account } from '../services/api';

export function BalanceCard({ account, onchainBalance }: { account: Account | null; onchainBalance: bigint | null }) {
  return (
    <section aria-label="balance">
      <h2>Vault balance</h2>
      {!account ? (
        <p>Loading…</p>
      ) : (
        <>
          <p className="big" data-testid="balance">
            {formatEth(account.balanceWei)}
          </p>
          <p className="muted">
            Indexed through block {account.indexedBlock} (head {account.chainHead}) · nonce {account.nonce}
            {onchainBalance !== null && <> · on-chain now: {formatEth(onchainBalance)}</>}
          </p>
          {account.stale ? (
            <p className="warn" data-testid="stale" role="status">
              Indexer is stale or catching up: balances may be out of date.
            </p>
          ) : (
            <p className="ok">Indexer up to date.</p>
          )}
        </>
      )}
    </section>
  );
}
