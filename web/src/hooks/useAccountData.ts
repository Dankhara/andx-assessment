import { useCallback, useEffect, useState } from 'react';
import { errorMessage } from '../lib/format';
import { ApiError, type Account, type Api, type HistoryItem } from '../services/api';
import type { Address, Wallet } from '../services/wallet';
import { useUnmountSignal } from './useUnmountSignal';

const PAGE_SIZE = 10;

interface Params {
  api: Api;
  wallet: Wallet;
  owner: Address;
  vault: Address;
  pollMs: number;
  notify(message: string): void;
}

/** Indexed balance, live on-chain balance and paginated history for one account, polled. */
export function useAccountData({ api, wallet, owner, vault, pollMs, notify }: Params) {
  const [account, setAccount] = useState<Account | null>(null);
  const [onchainBalance, setOnchainBalance] = useState<bigint | null>(null);
  const [walletBalance, setWalletBalance] = useState<bigint | null>(null);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const signal = useUnmountSignal();

  const refresh = useCallback(async () => {
    const s = signal();
    try {
      const [a, page, onchain, ownWallet] = await Promise.all([
        api.account(owner),
        api.history(owner, null, PAGE_SIZE),
        wallet.onchainBalance(vault, owner).catch(() => null),
        wallet.walletBalance(owner).catch(() => null),
      ]);
      if (s.aborted) return;
      setAccount(a);
      setHistory(page.items);
      setCursor(page.nextCursor);
      setOnchainBalance(onchain);
      setWalletBalance(ownWallet);
    } catch (e) {
      if (!s.aborted) notify(`Could not load account: ${e instanceof ApiError ? e.code : errorMessage(e)}`);
    }
  }, [api, wallet, owner, vault, notify, signal]);

  useEffect(() => {
    void refresh();
    const t = setInterval(() => void refresh(), pollMs);
    return () => clearInterval(t);
  }, [refresh, pollMs]);

  const loadMore = useCallback(async () => {
    if (!cursor) return;
    const s = signal();
    try {
      const page = await api.history(owner, cursor, PAGE_SIZE);
      if (s.aborted) return;
      setHistory((h) => [...h, ...page.items]);
      setCursor(page.nextCursor);
    } catch (e) {
      if (s.aborted) return;
      if (e instanceof ApiError && e.code === 'CURSOR_REORG') {
        notify('History changed due to a chain reorganization; reloaded from the top.');
        await refresh();
      } else {
        notify(`Could not load more history: ${e instanceof ApiError ? e.code : errorMessage(e)}`);
      }
    }
  }, [api, owner, cursor, notify, refresh, signal]);

  return { account, onchainBalance, walletBalance, history, hasMore: cursor !== null, refresh, loadMore };
}
