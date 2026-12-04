/**
 * `make seed`: deploy AndxVault to the local chain if needed, write deployments.json, and add
 * deterministic demo activity. Idempotent: re-running changes nothing once seeded.
 * Uses TEST-ONLY Anvil keys (see lib/testKeys.ts).
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseEther } from 'viem';
import { config, readDeployment, type Deployment } from '../config.js';
import { anvilAccount } from '../lib/testKeys.js';
import { clients, signWithdraw, vaultAbi } from '../lib/vaultClient.js';
import { log } from '../lib/log.js';

const ARTIFACT = process.env.ARTIFACT_PATH ?? '/app/artifacts/AndxVault.json';
const COPY_TO = process.env.DEPLOYMENTS_COPY_PATH; // e.g. /repo/deployments.json

async function ensureDeployed(): Promise<Deployment> {
  const { pub, wallet } = clients(config.rpcUrl);
  const chainId = await pub.getChainId();
  if (chainId !== config.chainId) throw new Error(`RPC chainId ${chainId} != ${config.chainId}`);
  const existing = readDeployment();
  if (existing && existing.chainId === chainId) {
    const code = await pub.getCode({ address: existing.address });
    if (code && code !== '0x') {
      log('info', 'vault already deployed', { address: existing.address, block: existing.deployBlock });
      return existing;
    }
    log('warn', 'deployments.json points at an address without code (chain was reset); redeploying', { address: existing.address });
  }
  const art = JSON.parse(readFileSync(ARTIFACT, 'utf8')) as { bytecode: { object: `0x${string}` } };
  const deployer = anvilAccount(0);
  const hash = await wallet(deployer).deployContract({ abi: vaultAbi, bytecode: art.bytecode.object, account: deployer, chain: undefined });
  const rcpt = await pub.waitForTransactionReceipt({ hash });
  if (rcpt.status !== 'success' || !rcpt.contractAddress) throw new Error('deploy failed');
  const dep: Deployment = {
    chainId,
    address: rcpt.contractAddress.toLowerCase() as `0x${string}`,
    deployBlock: Number(rcpt.blockNumber),
    deployBlockHash: rcpt.blockHash,
    txHash: hash,
  };
  mkdirSync(dirname(config.deploymentsPath), { recursive: true });
  writeFileSync(config.deploymentsPath, JSON.stringify(dep, null, 2) + '\n');
  log('info', 'vault deployed', { ...dep });
  return dep;
}

async function seedDemo(dep: Deployment): Promise<void> {
  const { pub, wallet } = clients(config.rpcUrl);
  const alice = anvilAccount(1);
  const bob = anvilAccount(2);
  const carol = anvilAccount(3);
  const submitter = anvilAccount(4);
  const liability = await pub.readContract({ address: dep.address, abi: vaultAbi, functionName: 'totalLiability' });
  if (liability > 0n) {
    log('info', 'demo data already present; skipping', { liability: liability.toString() });
    return;
  }
  const send = async (h: `0x${string}`) => {
    const r = await pub.waitForTransactionReceipt({ hash: h });
    if (r.status !== 'success') throw new Error(`demo tx ${h} reverted`);
    return r;
  };
  await send(await wallet(alice).writeContract({ address: dep.address, abi: vaultAbi, functionName: 'deposit', value: parseEther('1'), account: alice, chain: undefined }));
  await send(await wallet(bob).writeContract({ address: dep.address, abi: vaultAbi, functionName: 'deposit', value: parseEther('2.5'), account: bob, chain: undefined }));
  // 2^53 + 1 wei: proves exact handling of values JavaScript Number cannot represent.
  await send(await wallet(alice).writeContract({ address: dep.address, abi: vaultAbi, functionName: 'deposit', value: 9007199254740993n, account: alice, chain: undefined }));
  const block = await pub.getBlock();
  const auth = { owner: alice.address, recipient: carol.address, amount: parseEther('0.25'), nonce: 0n, deadline: block.timestamp + 3600n };
  const sig = await signWithdraw(alice, dep.chainId, dep.address, auth);
  // Submitted by a different account: anyone may relay an owner-signed authorization.
  await send(await wallet(submitter).writeContract({ address: dep.address, abi: vaultAbi, functionName: 'withdraw', args: [auth, sig], account: submitter, chain: undefined }));
  log('info', 'demo data seeded', { alice: alice.address, bob: bob.address, carol: carol.address });
}

async function main() {
  const dep = await ensureDeployed();
  if (COPY_TO) writeFileSync(COPY_TO, JSON.stringify(dep, null, 2) + '\n');
  if (process.env.SEED_DEMO !== '0') await seedDemo(dep);
  if (!existsSync(config.deploymentsPath)) throw new Error('deployments.json missing after seed');
}

main().catch((e) => {
  log('error', 'seed failed', { err: (e as Error).stack });
  process.exit(1);
});
