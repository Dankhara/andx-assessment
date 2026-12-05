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

/** The domain fields of OpenZeppelin EIP712, as used by the vault. */
const EIP712_DOMAIN_TYPE = [
  { name: 'name', type: 'string' },
  { name: 'version', type: 'string' },
  { name: 'chainId', type: 'uint256' },
  { name: 'verifyingContract', type: 'address' },
] as const;

export const withdrawDomain = (chainId: number, vault: Address) => ({ name: 'AndX Vault', version: '1', chainId: BigInt(chainId), verifyingContract: vault }) as const;

/**
 * JSON for eth_signTypedData_v4. The types must include EIP712Domain: without it viem serializes an
 * empty domain, the wallet signs a digest the vault rejects, and the user is not shown chain/contract.
 */
export function withdrawTypedDataJson(chainId: number, vault: Address, auth: WithdrawAuth): string {
  const domain = withdrawDomain(chainId, vault);
  return serializeTypedData({
    domain,
    types: { EIP712Domain: EIP712_DOMAIN_TYPE, ...withdrawTypes },
    primaryType: 'Withdraw',
    message: auth,
  });
}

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
  /** Native ETH held by the address itself (not vault credit). */
  async walletBalance(who: Address): Promise<bigint> {
    return BigInt((await this.p.request({ method: 'eth_getBalance', params: [who, 'latest'] })) as Hex);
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
    return (await this.p.request({ method: 'eth_signTypedData_v4', params: [auth.owner, withdrawTypedDataJson(chainId, vault, auth)] })) as Hex;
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
  const message = (e as Error)?.message ?? '';
  // Some providers only put the revert data in the message text: "custom error 0x<selector>: <args>".
  const inMessage = /custom error (0x[0-9a-fA-F]{8}):?\s*([0-9a-fA-F]*)/.exec(message);
  const data =
    (e as { data?: unknown })?.data ?? (e as { error?: { data?: unknown } })?.error?.data ?? (inMessage ? inMessage[1]! + inMessage[2]! : undefined);
  if (typeof data === 'string' && data.startsWith('0x') && data.length >= 10) {
    try {
      const d = decodeErrorResult({ abi: vaultAbi, data: data as Hex });
      return `${d.errorName}${d.args?.length ? `(${d.args.join(', ')})` : ''}`;
    } catch {
      /* fallthrough */
    }
  }
  return message.split('\n')[0] || 'unknown error';
}
