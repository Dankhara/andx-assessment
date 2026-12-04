import { decodeErrorResult, decodeFunctionResult, encodeFunctionData, numberToHex, serializeTypedData, type Hex } from 'viem';
import { vaultAbi } from './abi';
import type { Eip1193Provider } from './eip1193';

export type Address = `0x${string}`;

export interface WithdrawAuth {
  owner: `0x${string}`;
  recipient: `0x${string}`;
  amount: bigint;
  nonce: bigint;
  deadline: bigint;
}

export interface Receipt {
  status: 'success' | 'reverted';
  blockNumber: number;
  blockHash: string;
  transactionHash: string;
  gasUsed: bigint;
}

export const withdrawTypes = {
  Withdraw: [
    { name: 'owner', type: 'address' },
    { name: 'recipient', type: 'address' },
    { name: 'amount', type: 'uint256' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
} as const;

export class Wallet {
  constructor(readonly p: Eip1193Provider) {}

  async connect(): Promise<`0x${string}` | null> {
    const a = (await this.p.request({ method: 'eth_requestAccounts' })) as string[];
    return (a[0]?.toLowerCase() as `0x${string}`) ?? null;
  }
  async chainId(): Promise<number> {
    return Number(await this.p.request({ method: 'eth_chainId' }));
  }
  async switchChain(id: number): Promise<void> {
    await this.p.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: numberToHex(id) }] });
  }
  async blockNumber(): Promise<number> {
    return Number(await this.p.request({ method: 'eth_blockNumber' }));
  }
  async blockTimestamp(): Promise<bigint> {
    const b = (await this.p.request({ method: 'eth_getBlockByNumber', params: ['latest', false] })) as { timestamp: Hex };
    return BigInt(b.timestamp);
  }
  async gasPrice(): Promise<bigint> {
    return BigInt((await this.p.request({ method: 'eth_gasPrice' })) as Hex);
  }
  private async call(vault: `0x${string}`, fn: 'balances' | 'nonces', who: `0x${string}`): Promise<bigint> {
    const data = encodeFunctionData({ abi: vaultAbi, functionName: fn, args: [who] });
    const r = (await this.p.request({ method: 'eth_call', params: [{ to: vault, data }, 'latest'] })) as Hex;
    return decodeFunctionResult({ abi: vaultAbi, functionName: fn, data: r }) as bigint;
  }
  onchainBalance(vault: `0x${string}`, who: `0x${string}`) {
    return this.call(vault, 'balances', who);
  }
  onchainNonce(vault: `0x${string}`, who: `0x${string}`) {
    return this.call(vault, 'nonces', who);
  }

  /** eth_signTypedData_v4: the wallet shows owner/recipient/amount/nonce/deadline and the domain (chain + vault). */
  async signWithdraw(chainId: number, vault: `0x${string}`, auth: WithdrawAuth): Promise<Hex> {
    const json = serializeTypedData({
      domain: { name: 'AndX Vault', version: '1', chainId, verifyingContract: vault },
      types: withdrawTypes,
      primaryType: 'Withdraw',
      message: auth,
    });
    return (await this.p.request({ method: 'eth_signTypedData_v4', params: [auth.owner, json] })) as Hex;
  }

  async estimateWithdrawGas(from: `0x${string}`, vault: `0x${string}`, auth: WithdrawAuth, sig: Hex): Promise<bigint> {
    const data = encodeFunctionData({ abi: vaultAbi, functionName: 'withdraw', args: [auth, sig] });
    return BigInt((await this.p.request({ method: 'eth_estimateGas', params: [{ from, to: vault, data }] })) as Hex);
  }

  async sendDeposit(from: `0x${string}`, vault: `0x${string}`, value: bigint): Promise<Hex> {
    const data = encodeFunctionData({ abi: vaultAbi, functionName: 'deposit' });
    return (await this.p.request({ method: 'eth_sendTransaction', params: [{ from, to: vault, data, value: numberToHex(value) }] })) as Hex;
  }

  async sendWithdraw(from: `0x${string}`, vault: `0x${string}`, auth: WithdrawAuth, sig: Hex, gas?: bigint): Promise<Hex> {
    const data = encodeFunctionData({ abi: vaultAbi, functionName: 'withdraw', args: [auth, sig] });
    return (await this.p.request({
      method: 'eth_sendTransaction',
      params: [{ from, to: vault, data, ...(gas ? { gas: numberToHex(gas) } : {}) }],
    })) as Hex;
  }

  /** Polls for the receipt. A tx hash alone is never treated as success. */
  async waitReceipt(hash: Hex, signal: AbortSignal, pollMs = 500): Promise<Receipt> {
    for (;;) {
      if (signal.aborted) throw new DOMException('aborted', 'AbortError');
      const r = (await this.p.request({ method: 'eth_getTransactionReceipt', params: [hash] })) as {
        status: Hex;
        blockNumber: Hex;
        blockHash: string;
        transactionHash: string;
        gasUsed: Hex;
      } | null;
      if (r) {
        return {
          status: r.status === '0x1' ? 'success' : 'reverted',
          blockNumber: Number(r.blockNumber),
          blockHash: r.blockHash,
          transactionHash: r.transactionHash,
          gasUsed: BigInt(r.gasUsed),
        };
      }
      await new Promise((res) => setTimeout(res, pollMs));
    }
  }
}

/** Human-readable reason for a contract revert surfaced by a wallet/RPC error (best effort). */
export function revertReason(e: unknown): string {
  const data = (e as { data?: unknown })?.data ?? (e as { error?: { data?: unknown } })?.error?.data;
  if (typeof data === 'string' && data.startsWith('0x') && data.length >= 10) {
    try {
      const d = decodeErrorResult({ abi: vaultAbi, data: data as Hex });
      return `${d.errorName}${d.args?.length ? `(${d.args.join(', ')})` : ''}`;
    } catch {
      /* fallthrough */
    }
  }
  return (e as Error)?.message?.split('\n')[0] ?? 'unknown error';
}
