import { shortHex } from '../lib/format';
import type { WalletConnection } from '../hooks/useWalletConnection';

const DEMO_ACCOUNTS = [1, 2, 3, 5, 6];

interface Props {
  connection: WalletConnection;
  demoAvailable: boolean;
  expectedChain: number;
  vault: string | null;
}

export function WalletPanel({ connection, demoAvailable, expectedChain, vault }: Props) {
  const { wallet, kind, demo, account, chainId, connect, switchChain } = connection;
  const wrongChain = chainId !== null && chainId !== expectedChain;
  return (
    <section aria-label="wallet">
      {!wallet ? (
        <div className="row">
          <button onClick={() => void connect('injected')}>Connect browser wallet</button>
          {demoAvailable && <button onClick={() => void connect('demo')}>Use demo wallet (TEST ONLY)</button>}
        </div>
      ) : (
        <div>
          {kind === 'demo' && (
            <p className="warn">
              TEST-ONLY demo wallet using a public Anvil key. Never use on a real network.{' '}
              <label>
                account #
                <select aria-label="demo account" value={demo?.index ?? 1} onChange={(e) => demo?.setAccountIndex?.(Number(e.target.value))}>
                  {DEMO_ACCOUNTS.map((i) => (
                    <option key={i} value={i}>
                      {i}
                    </option>
                  ))}
                </select>
              </label>
            </p>
          )}
          <p>
            Account: <code data-testid="account">{account ?? '—'}</code>
          </p>
          <p>
            Chain: <code data-testid="chain">{chainId ?? '—'}</code>{' '}
            {vault && (
              <>
                · Vault <code>{shortHex(vault)}</code>
              </>
            )}
          </p>
        </div>
      )}
      {wrongChain && (
        <p className="err" role="alert">
          Wrong network ({chainId}). This app only works on chainId {expectedChain}.{' '}
          <button onClick={() => void switchChain(expectedChain)}>Switch network</button>
        </p>
      )}
    </section>
  );
}
