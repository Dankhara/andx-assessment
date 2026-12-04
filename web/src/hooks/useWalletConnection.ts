import { useEffect, useState } from 'react';
import { errorMessage } from '../lib/format';
import { isUserRejection, type Eip1193Provider } from '../services/eip1193';
import { Wallet, type Address } from '../services/wallet';

export type DemoProvider = Eip1193Provider & { setAccountIndex?(i: number): void; index?: number };

export interface WalletProviders {
  injected?: Eip1193Provider | null;
  /** TEST-ONLY local key provider. */
  demo?: () => DemoProvider;
}

export type WalletKind = 'injected' | 'demo';

export interface WalletConnection {
  wallet: Wallet | null;
  kind: WalletKind | null;
  demo: DemoProvider | null;
  account: Address | null;
  chainId: number | null;
  connect(kind: WalletKind): Promise<void>;
  switchChain(chainId: number): Promise<void>;
}

type Notify = (message: string | null) => void;

/** Owns the wallet connection and reports account/network changes through `notify`. */
export function useWalletConnection(providers: WalletProviders, notify: Notify): WalletConnection {
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [kind, setKind] = useState<WalletKind | null>(null);
  const [demo, setDemo] = useState<DemoProvider | null>(null);
  const [account, setAccount] = useState<Address | null>(null);
  const [chainId, setChainId] = useState<number | null>(null);

  useEffect(() => {
    if (!wallet) return;
    const p = wallet.p;
    const onAccounts = (accounts: unknown) => {
      const next = ((accounts as string[])[0]?.toLowerCase() as Address | undefined) ?? null;
      notify(next ? 'Wallet account changed: pending actions were cleared.' : 'Wallet disconnected.');
      setAccount(next);
    };
    const onChain = (id: unknown) => {
      notify('Network changed: pending actions were cleared.');
      setChainId(Number(id));
    };
    p.on?.('accountsChanged', onAccounts);
    p.on?.('chainChanged', onChain);
    return () => {
      p.removeListener?.('accountsChanged', onAccounts);
      p.removeListener?.('chainChanged', onChain);
    };
  }, [wallet, notify]);

  async function connect(next: WalletKind) {
    const provider = next === 'injected' ? providers.injected : providers.demo?.();
    if (!provider) {
      notify('No browser wallet found. Install MetaMask or use the test-only demo wallet.');
      return;
    }
    const w = new Wallet(provider);
    try {
      const [a, c] = [await w.connect(), await w.chainId()];
      notify(null);
      setWallet(w);
      setKind(next);
      setDemo(next === 'demo' ? (provider as DemoProvider) : null);
      setAccount(a);
      setChainId(c);
    } catch (e) {
      notify(isUserRejection(e) ? 'Connection request rejected in the wallet.' : `Wallet error: ${errorMessage(e)}`);
    }
  }

  async function switchChain(target: number) {
    if (!wallet) return;
    try {
      await wallet.switchChain(target);
      setChainId(await wallet.chainId());
    } catch (e) {
      notify(
        isUserRejection(e)
          ? 'Network switch rejected.'
          : `Switch failed: ${errorMessage(e)}. Add network: RPC http://127.0.0.1:8545, chainId ${target}.`,
      );
    }
  }

  return { wallet, kind, demo, account, chainId, connect, switchChain };
}
