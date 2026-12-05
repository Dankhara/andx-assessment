import { formatEth } from '../lib/format';
import type { Account } from '../services/api';

interface Props {
  /** Indexed view from the API: the balance the app works with. */
  account: Account | null;
  /** Same vault balance read live from the contract; shown only while the indexer lags behind it. */
  onchainBalance: bigint | null;
  /** ETH held by the address itself; withdrawals pay out here, not into vault credit. */
  walletBalance: bigint | null;
}

export function BalanceCard({ account, onchainBalance, walletBalance }: Props) {
  if (!account) {
    return (
      <section aria-label="balance">
        <h2>Balances</h2>
        <p>Loading…</p>
      </section>
    );
  }
  const catchingUp = onchainBalance !== null && onchainBalance !== BigInt(account.balanceWei);
  return (
    <section aria-label="balance">
      <h2>Balances</h2>
      <dl className="balances">
        <dt>In the vault</dt>
        <dd className="big" data-testid="balance">
          {formatEth(account.balanceWei)}
        </dd>
        <dt>In your wallet</dt>
        <dd data-testid="wallet-balance">{walletBalance === null ? '—' : formatEth(walletBalance)}</dd>
      </dl>
      <p className="muted">
        Withdrawals pay out from the vault to the recipient&apos;s wallet. Indexed through block {account.indexedBlock} · nonce {account.nonce}
      </p>
      {catchingUp && (
        <p className="muted" data-testid="onchain-pending">
          The contract already shows {formatEth(onchainBalance)}; the indexer is catching up.
        </p>
      )}
      {account.stale ? (
        <p className="warn" data-testid="stale" role="status">
          Indexer is stale or catching up: balances may be out of date.
        </p>
      ) : (
        <p className="ok">Indexer up to date.</p>
      )}
    </section>
  );
}
