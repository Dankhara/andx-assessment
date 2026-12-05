import { describe, it, expect } from 'vitest';
import { recoverTypedDataAddress, type Hex } from 'viem';
import { createDemoProvider } from '../src/services/demoProvider';
import { Wallet, withdrawTypedDataJson, withdrawTypes, type WithdrawAuth } from '../src/services/wallet';

const VAULT = '0x5fbdb2315678afecb367f032d93f642f64180aa3';

describe('demo wallet (TEST-ONLY keys)', () => {
  it('signs EIP-712 withdrawals that recover to the owner', async () => {
    const provider = createDemoProvider('http://127.0.0.1:1', 1);
    const wallet = new Wallet(provider);
    const owner = (await wallet.connect())!;
    const auth: WithdrawAuth = {
      owner,
      recipient: '0x5e97870f263700f46aa00d967821199b9bc5a120',
      amount: 100000000000000000n,
      nonce: 1n,
      deadline: 1796448283n,
    };
    const sig = await wallet.signWithdraw(31337, VAULT, auth);
    const signer = await recoverTypedDataAddress({
      domain: { name: 'AndX Vault', version: '1', chainId: 31337, verifyingContract: VAULT },
      types: withdrawTypes,
      primaryType: 'Withdraw',
      message: auth,
      signature: sig as Hex,
    });
    expect(signer.toLowerCase()).toBe(owner.toLowerCase());
  });

  it('sends the full EIP-712 domain to the wallet, so it can show chain and contract', () => {
    const auth: WithdrawAuth = { owner: VAULT, recipient: VAULT, amount: 1n, nonce: 0n, deadline: 1n };
    const td = JSON.parse(withdrawTypedDataJson(31337, VAULT, auth));
    expect(td.domain).toEqual({ name: 'AndX Vault', version: '1', chainId: '31337', verifyingContract: VAULT });
    expect(td.types.EIP712Domain.map((f: { name: string }) => f.name)).toEqual(['name', 'version', 'chainId', 'verifyingContract']);
    expect(td.message).toMatchObject({ amount: '1', nonce: '0', deadline: '1' });
  });
});
