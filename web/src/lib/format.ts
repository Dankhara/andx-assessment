import { formatEther } from 'viem';

export const shortHex = (s: string) => `${s.slice(0, 8)}…${s.slice(-6)}`;

export const formatEth = (wei: string | bigint) => `${formatEther(BigInt(wei))} ETH`;

export const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));
