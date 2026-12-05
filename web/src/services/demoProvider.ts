/**
 * TEST-ONLY demo wallet. Wraps one of Anvil's publicly known dev keys in an EIP-1193 provider so
 * the same UI code path works without a browser extension. Never use these keys on a real network.
 */
import { createWalletClient, http, type TypedDataDefinition } from 'viem';
import { mnemonicToAccount } from 'viem/accounts';
import { foundry } from 'viem/chains';
import type { Eip1193Provider } from './eip1193';

type Field = { name: string; type: string };
type TypedDataJson = { domain: Record<string, unknown>; types: Record<string, Field[]>; primaryType: string; message: Record<string, unknown> };

/**
 * eth_signTypedData_v4 carries JSON, where uint256 values arrive as decimal strings. Restore them
 * to bigint from the declared field types so the signed struct is exactly the one the app built.
 */
function parseTypedDataJson(json: string): TypedDataDefinition {
  const td = JSON.parse(json) as TypedDataJson;
  const { EIP712Domain: domainTypes, ...types } = td.types;
  const revive = (fields: Field[] | undefined, value: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(value).map(([k, v]) => {
      const type = fields?.find((f) => f.name === k)?.type ?? '';
      return [k, /^u?int\d*$/.test(type) && typeof v === 'string' ? BigInt(v) : v];
    }));
  return {
    domain: revive(domainTypes, td.domain),
    types,
    primaryType: td.primaryType,
    message: revive(types[td.primaryType], td.message),
  } as unknown as TypedDataDefinition;
}

export const DEMO_MNEMONIC = 'test test test test test test test test test test test junk'; // Anvil default, public

export function createDemoProvider(rpcUrl: string, initialIndex = 1): Eip1193Provider & { setAccountIndex(i: number): void; index: number } {
  let index = initialIndex;
  let account = mnemonicToAccount(DEMO_MNEMONIC, { addressIndex: index });
  const listeners = new Map<string, Set<(...a: unknown[]) => void>>();
  const emit = (ev: string, ...a: unknown[]) => listeners.get(ev)?.forEach((f) => f(...a));
  const forward = async (method: string, params: unknown[] = []) => {
    const r = await fetch(rpcUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    const j = (await r.json()) as { result?: unknown; error?: { code: number; message: string } };
    if (j.error) throw Object.assign(new Error(j.error.message), { code: j.error.code });
    return j.result;
  };
  const p = {
    get index() {
      return index;
    },
    setAccountIndex(i: number) {
      index = i;
      account = mnemonicToAccount(DEMO_MNEMONIC, { addressIndex: i });
      emit('accountsChanged', [account.address]);
    },
    async request({ method, params = [] }: { method: string; params?: unknown[] }) {
      switch (method) {
        case 'eth_requestAccounts':
        case 'eth_accounts':
          return [account.address];
        case 'eth_signTypedData_v4': {
          const [, json] = params as [string, string];
          return account.signTypedData(parseTypedDataJson(json));
        }
        case 'eth_sendTransaction': {
          const [tx] = params as [{ to: `0x${string}`; data?: `0x${string}`; value?: `0x${string}`; gas?: `0x${string}` }];
          const w = createWalletClient({ account, chain: foundry, transport: http(rpcUrl) });
          return w.sendTransaction({ to: tx.to, data: tx.data, value: tx.value ? BigInt(tx.value) : 0n, gas: tx.gas ? BigInt(tx.gas) : undefined });
        }
        case 'wallet_switchEthereumChain':
          return null;
        default:
          return forward(method, params);
      }
    },
    on(ev: string, fn: (...a: unknown[]) => void) {
      if (!listeners.has(ev)) listeners.set(ev, new Set());
      listeners.get(ev)!.add(fn);
    },
    removeListener(ev: string, fn: (...a: unknown[]) => void) {
      listeners.get(ev)?.delete(fn);
    },
  };
  return p;
}
