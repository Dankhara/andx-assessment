/**
 * TEST-ONLY KEYS. These are Anvil's publicly documented default dev accounts (mnemonic
 * "test test test ... junk"). They hold value only on a local chain (chainId 31337).
 * Never fund them on any real network.
 */
import { mnemonicToAccount } from 'viem/accounts';
import { toHex } from 'viem';

export const ANVIL_MNEMONIC = 'test test test test test test test test test test test junk';

export function anvilAccount(i: number) {
  return mnemonicToAccount(ANVIL_MNEMONIC, { addressIndex: i });
}

export function anvilPrivateKey(i: number): `0x${string}` {
  const k = anvilAccount(i).getHdKey().privateKey;
  if (!k) throw new Error('no key');
  return toHex(k);
}
