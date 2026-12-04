import { useState } from 'react';
import { AccountDashboard } from './components/AccountDashboard';
import { WalletPanel } from './components/WalletPanel';
import { useApiConfig } from './hooks/useApiConfig';
import { useWalletConnection, type WalletProviders } from './hooks/useWalletConnection';
import { EXPECTED_CHAIN_ID } from './services/abi';
import type { Api } from './services/api';

export interface AppProps {
  api: Api;
  providers: WalletProviders;
  pollMs?: number;
  reconcileTimeoutMs?: number;
}

export function App({ api, providers, pollMs = 3000, reconcileTimeoutMs = 60_000 }: AppProps) {
  const [notice, setNotice] = useState<string | null>(null);
  const { config, error: configError } = useApiConfig(api);
  const connection = useWalletConnection(providers, setNotice);
  const { wallet, account, chainId } = connection;
  const expectedChain = config?.chainId ?? EXPECTED_CHAIN_ID;

  return (
    <main>
      <h1>
        AndX Vault <small>local chain {expectedChain}</small>
      </h1>
      {configError && (
        <p className="err" role="alert">
          API: {configError}
        </p>
      )}
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}

      <WalletPanel connection={connection} demoAvailable={!!providers.demo} expectedChain={expectedChain} vault={config?.contract ?? null} />

      {wallet && account && config && chainId === expectedChain && (
        <AccountDashboard
          key={`${account}:${chainId}`}
          api={api}
          wallet={wallet}
          owner={account}
          chainId={chainId}
          vault={config.contract}
          pollMs={pollMs}
          reconcileTimeoutMs={reconcileTimeoutMs}
          notify={setNotice}
        />
      )}
    </main>
  );
}
