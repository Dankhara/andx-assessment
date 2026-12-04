/** Sends N mixed deposits/withdrawals from TEST-ONLY anvil accounts 11..20 (for the kill/restart drill). */
import { parseEther } from 'viem';
import { config, readDeployment } from '../config.js';
import { anvilAccount } from '../lib/testKeys.js';
import { clients, signWithdraw, vaultAbi } from '../lib/vaultClient.js';

const N = Number(process.env.TX_COUNT ?? 60);
const dep = readDeployment();
if (!dep) throw new Error('not deployed');
const { pub, wallet } = clients(config.rpcUrl);
let sent = 0;
for (let i = 0; i < N; i++) {
  const who = anvilAccount(11 + (i % 10));
  const nonce = await pub.readContract({ address: dep.address, abi: vaultAbi, functionName: 'nonces', args: [who.address] });
  const bal = await pub.readContract({ address: dep.address, abi: vaultAbi, functionName: 'balances', args: [who.address] });
  let h;
  if (i % 3 === 2 && bal > 0n) {
    const ts = (await pub.getBlock()).timestamp;
    const auth = { owner: who.address, recipient: anvilAccount(3).address, amount: bal / 3n || 1n, nonce, deadline: ts + 600n };
    h = await wallet(anvilAccount(4)).writeContract({ address: dep.address, abi: vaultAbi, functionName: 'withdraw', args: [auth, await signWithdraw(who, dep.chainId, dep.address, auth)], account: anvilAccount(4), chain: undefined });
  } else {
    h = await wallet(who).writeContract({ address: dep.address, abi: vaultAbi, functionName: 'deposit', value: parseEther('0.01') + BigInt(i), account: who, chain: undefined });
  }
  await pub.waitForTransactionReceipt({ hash: h });
  sent++;
}
console.log(JSON.stringify({ sent, head: Number(await pub.getBlockNumber()) }));
