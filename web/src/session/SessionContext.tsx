import { createContext, useContext } from 'react';
import type { Account, Api } from '../services/api';
import type { Address, Wallet } from '../services/wallet';

/** Everything a feature needs about the connected account on the expected network. */
export interface Session {
  api: Api;
  wallet: Wallet;
  owner: Address;
  chainId: number;
  vault: Address;
  /** Latest indexed view of the account; null until the first load. */
  indexed: Account | null;
  reconcileTimeoutMs: number;
  refresh(): Promise<void>;
}

export const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const s = useContext(SessionContext);
  if (!s) throw new Error('useSession must be used inside a SessionContext provider');
  return s;
}
