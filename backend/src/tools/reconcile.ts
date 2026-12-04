/**
 * Reconciles the API projection against the chain for all 30 TEST-ONLY anvil accounts and the
 * vault's total liability. Waits until the API has indexed the current head. Exit 1 on mismatch.
 */
import { config, readDeployment } from '../config.js';
import { anvilAccount } from '../lib/testKeys.js';
import { clients, vaultAbi } from '../lib/vaultClient.js';

const API = process.env.API_URL ?? 'http://api:8080';
const dep = readDeployment();
if (!dep) throw new Error('not deployed');
const { pub } = clients(config.rpcUrl);
const head = Number(await pub.getBlockNumber());
let acct: { indexedBlock: number } = { indexedBlock: -1 };
for (let i = 0; i < 120 && acct.indexedBlock < head; i++) {
  acct = (await (await fetch(`${API}/v1/accounts/${anvilAccount(0).address}`)).json()) as { indexedBlock: number };
  if (acct.indexedBlock < head) await new Promise((r) => setTimeout(r, 500));
}
const mismatches = [];
let projectedSum = 0n;
for (let i = 0; i < 30; i++) {
  const a = anvilAccount(i).address;
  const api = (await (await fetch(`${API}/v1/accounts/${a}`)).json()) as { balanceWei: string; nonce: string };
  const bal = await pub.readContract({ address: dep.address, abi: vaultAbi, functionName: 'balances', args: [a], blockNumber: BigInt(head) });
  const non = await pub.readContract({ address: dep.address, abi: vaultAbi, functionName: 'nonces', args: [a], blockNumber: BigInt(head) });
  projectedSum += BigInt(api.balanceWei);
  if (api.balanceWei !== bal.toString() || api.nonce !== non.toString()) mismatches.push({ account: a, api, chain: { balance: bal.toString(), nonce: non.toString() } });
}
const liability = await pub.readContract({ address: dep.address, abi: vaultAbi, functionName: 'totalLiability', blockNumber: BigInt(head) });
const out = { head, indexedBlock: acct.indexedBlock, accountsChecked: 30, mismatches, projectedSum: projectedSum.toString(), chainTotalLiability: liability.toString(), ok: mismatches.length === 0 && projectedSum === liability };
console.log(JSON.stringify(out, null, 2));
process.exit(out.ok ? 0 : 1);
