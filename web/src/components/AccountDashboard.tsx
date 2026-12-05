import { useMemo } from 'react';
import { useAccountData } from '../hooks/useAccountData';
import type { Api } from '../services/api';
import type { Address, Wallet } from '../services/wallet';
import { SessionContext, type Session } from '../session/SessionContext';
import { BalanceCard } from './BalanceCard';
import { DepositSection } from './DepositSection';
import { HistorySection } from './HistorySection';
import { WithdrawSection } from './WithdrawSection';

interface Props {
  api: Api;
  wallet: Wallet;
  owner: Address;
  chainId: number;
  vault: Address;
  pollMs: number;
  reconcileTimeoutMs: number;
  notify(message: string): void;
}

/**
 * Everything shown for one (account, network) session. The parent mounts it with a key per
 * session, so an account or network change discards all of its state and in-flight work.
 */
export function AccountDashboard({ api, wallet, owner, chainId, vault, pollMs, reconcileTimeoutMs, notify }: Props) {
  const data = useAccountData({ api, wallet, owner, vault, pollMs, notify });
  const session = useMemo<Session>(
    () => ({ api, wallet, owner, chainId, vault, indexed: data.account, reconcileTimeoutMs, refresh: data.refresh }),
    [api, wallet, owner, chainId, vault, data.account, reconcileTimeoutMs, data.refresh],
  );
  return (
    <SessionContext.Provider value={session}>
      <BalanceCard account={data.account} onchainBalance={data.onchainBalance} walletBalance={data.walletBalance} />
      <DepositSection />
      <WithdrawSection />
      <HistorySection items={data.history} hasMore={data.hasMore} onLoadMore={() => void data.loadMore()} />
    </SessionContext.Provider>
  );
}
