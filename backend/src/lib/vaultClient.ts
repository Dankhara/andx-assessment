import { createPublicClient, createWalletClient, http, type Account, type Chain } from 'viem';
import { foundry } from 'viem/chains';
import { vaultAbi } from '../indexer/abi.js';

export const localChain: Chain = foundry; // chainId 31337

export function clients(rpcUrl: string) {
  const pub = createPublicClient({ chain: localChain, transport: http(rpcUrl, { retryCount: 0 }) });
  const wallet = (account: Account) => createWalletClient({ chain: localChain, transport: http(rpcUrl, { retryCount: 0 }), account });
  return { pub, wallet };
}

export interface WithdrawAuth {
  owner: `0x${string}`;
  recipient: `0x${string}`;
  amount: bigint;
  nonce: bigint;
  deadline: bigint;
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

export function domain(chainId: number, vault: `0x${string}`) {
  return { name: 'AndX Vault', version: '1', chainId, verifyingContract: vault } as const;
}

export async function signWithdraw(account: Account, chainId: number, vault: `0x${string}`, auth: WithdrawAuth): Promise<`0x${string}`> {
  if (!account.signTypedData) throw new Error('account cannot sign typed data');
  return account.signTypedData({ domain: domain(chainId, vault), types: withdrawTypes, primaryType: 'Withdraw', message: auth });
}

export { vaultAbi };
