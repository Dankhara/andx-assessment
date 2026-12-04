/**
 * Integration tests against a REAL local chain (anvil): deployment, signed withdrawals submitted by
 * another account, real reorgs via evm_snapshot/evm_revert + replacement blocks, a transaction
 * re-mined on a replacement branch, cursor stability, and the 20-way concurrent race.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type pg from 'pg';
import { parseEther, type Hex } from 'viem';
import { Indexer } from '../src/indexer/indexer.js';
import { ViemChainSource } from '../src/indexer/source.js';
import { Store } from '../src/indexer/store.js';
import type { Namespace } from '../src/indexer/types.js';
import { anvilAccount } from '../src/lib/testKeys.js';
import { clients, signWithdraw, vaultAbi } from '../src/lib/vaultClient.js';
import { freshDb, defaultOpts, drain, api, rpc, TEST_RPC, balances } from './helpers.js';

const ARTIFACT = [process.env.ARTIFACT_PATH, resolve(import.meta.dirname, '../../contracts/out/AndxVault.sol/AndxVault.json')].find(
  (p): p is string => !!p && existsSync(p),
)!;

const { pub, wallet } = clients(TEST_RPC);
const deployer = anvilAccount(0);
const alice = anvilAccount(1);
const bob = anvilAccount(2);
const carol = anvilAccount(3);
const submitter = anvilAccount(4);

async function ok(hash: Hex) {
  const r = await pub.waitForTransactionReceipt({ hash });
  expect(r.status).toBe('success');
  return r;
}

describe('real local chain', () => {
  let pool: pg.Pool;
  let vault: `0x${string}`;
  let ns: Namespace;
  let store: Store;
  let indexer: Indexer;

  const deposit = async (who = alice, eth = '1') =>
    ok(await wallet(who).writeContract({ address: vault, abi: vaultAbi, functionName: 'deposit', value: parseEther(eth), account: who, chain: undefined }));
  const onchain = async (who: `0x${string}`) => ({
    balance: (await pub.readContract({ address: vault, abi: vaultAbi, functionName: 'balances', args: [who] })).toString(),
    nonce: (await pub.readContract({ address: vault, abi: vaultAbi, functionName: 'nonces', args: [who] })).toString(),
  });
  const projected = async (who: `0x${string}`) => (await balances(pool, ns))[who.toLowerCase()] ?? { balance: '0', nonce: '0' };

  beforeAll(async () => {
    await rpc('evm_setAutomine', [true]);
    pool = await freshDb();
    const art = JSON.parse(readFileSync(ARTIFACT, 'utf8'));
    const r = await ok(await wallet(deployer).deployContract({ abi: vaultAbi, bytecode: art.bytecode.object, account: deployer, chain: undefined }));
    vault = r.contractAddress!.toLowerCase() as `0x${string}`;
    ns = { chainId: 31337, contract: vault };
    store = new Store(pool, ns);
    const source = new ViemChainSource(TEST_RPC, vault, 5000);
    await store.initCheckpoint(await source.getHeader(Number(r.blockNumber) - 1), Number(r.blockNumber));
    indexer = new Indexer(store, source, defaultOpts);
  });
  afterAll(async () => {
    await rpc('evm_setAutomine', [true]).catch(() => {});
    await pool.end();
  });

  it('end to end: deposit, owner signs, ANOTHER account submits, indexer + API reconcile with chain', async () => {
    await deposit(alice, '3');
    const now = (await pub.getBlock()).timestamp;
    const auth = { owner: alice.address, recipient: carol.address, amount: parseEther('1.25'), nonce: 0n, deadline: now + 600n };
    const sig = await signWithdraw(alice, 31337, vault, auth);
    // the contract's digest() matches what the wallet signed (independent EIP-712 implementation in viem)
    const carolBefore = await pub.getBalance({ address: carol.address });
    const rc = await ok(await wallet(submitter).writeContract({ address: vault, abi: vaultAbi, functionName: 'withdraw', args: [auth, sig], account: submitter, chain: undefined }));
    expect(rc.from.toLowerCase()).toBe(submitter.address.toLowerCase());
    expect((await pub.getBalance({ address: carol.address })) - carolBefore).toBe(parseEther('1.25'));
    await drain(indexer);
    expect(await projected(alice.address)).toEqual(await onchain(alice.address));
    const app = await api(pool, ns);
    const acct = (await app.inject(`/v1/accounts/${alice.address}`)).json();
    expect(acct).toMatchObject({ balanceWei: parseEther('1.75').toString(), nonce: '1', stale: false });
    const hist = (await app.inject(`/v1/accounts/${alice.address}/history`)).json();
    expect(hist.items[0]).toMatchObject({ kind: 'withdrawal', recipient: carol.address.toLowerCase(), amountWei: parseEther('1.25').toString(), nonce: '0', transactionHash: rc.transactionHash });
    // recipient does not receive vault credit
    expect((await app.inject(`/v1/accounts/${carol.address}`)).json()).toMatchObject({ balanceWei: '0', nonce: '0' });
    await app.close();
  });

  it('real reorg (snapshot/revert + replacement blocks) removes a withdrawal from the projection', async () => {
    const snap = await rpc<string>('evm_snapshot');
    const before = await onchain(alice.address);
    const now = (await pub.getBlock()).timestamp;
    const auth = { owner: alice.address, recipient: carol.address, amount: parseEther('0.5'), nonce: BigInt(before.nonce), deadline: now + 600n };
    await ok(await wallet(submitter).writeContract({ address: vault, abi: vaultAbi, functionName: 'withdraw', args: [auth, await signWithdraw(alice, 31337, vault, auth)], account: submitter, chain: undefined }));
    await rpc('anvil_mine', ['0x1']);
    await drain(indexer);
    expect((await projected(alice.address)).nonce).toBe(String(Number(before.nonce) + 1));

    expect(await rpc('evm_revert', [snap])).toBe(true);
    await rpc('anvil_mine', ['0x3']); // replacement branch, longer than the orphaned one
    const outs = await drain(indexer);
    expect(outs[0]).toMatchObject({ kind: 'reorg' });
    expect(await projected(alice.address)).toEqual(before);
    expect(await onchain(alice.address)).toEqual(before);
    expect((await store.getCheckpoint())!.blockHash).toBe((await pub.getBlock()).hash.toLowerCase());
  });

  it('the same signed transaction re-mined on a replacement branch is canonical exactly once', async () => {
    const snap = await rpc<string>('evm_snapshot');
    const nonce = await pub.getTransactionCount({ address: bob.address });
    const gasPrice = await pub.getGasPrice();
    const raw = await wallet(bob).signTransaction({
      to: vault,
      data: '0xd0e30db0', // deposit()
      value: parseEther('0.7'),
      nonce,
      gas: 100_000n,
      gasPrice: gasPrice * 2n,
      chain: undefined,
      account: bob,
    } as never);
    const h1 = await pub.sendRawTransaction({ serializedTransaction: raw });
    const r1 = await ok(h1);
    await drain(indexer);
    const bobBefore = await projected(bob.address);

    await rpc('evm_revert', [snap]);
    await rpc('anvil_mine', ['0x1']); // shift the tx to a different height on the new branch
    const h2 = await pub.sendRawTransaction({ serializedTransaction: raw });
    expect(h2).toBe(h1); // same transaction
    const r2 = await ok(h2);
    expect(r2.blockHash).not.toBe(r1.blockHash);
    await rpc('anvil_mine', ['0x1']);
    await drain(indexer);
    const rows = (await pool.query('SELECT block_hash FROM events WHERE contract=$1 AND tx_hash=$2', [vault, h1.toLowerCase()])).rows;
    expect(rows).toEqual([{ block_hash: r2.blockHash.toLowerCase() }]);
    expect(await projected(bob.address)).toEqual(bobBefore); // credited once, not twice
    expect(await projected(bob.address)).toEqual(await onchain(bob.address));
  });

  it('history cursor: new blocks cause no duplicates/skips; a reorged snapshot returns 409', async () => {
    const dave = anvilAccount(5);
    for (let i = 0; i < 3; i++) await deposit(dave, `0.0${i + 1}`);
    await drain(indexer);
    const app = await api(pool, ns);
    const p1 = (await app.inject(`/v1/accounts/${dave.address}/history?limit=2`)).json();
    expect(p1.items).toHaveLength(2);
    // more activity lands after the snapshot
    await deposit(dave, '0.09');
    await deposit(dave, '0.08');
    await drain(indexer);
    const p2 = (await app.inject(`/v1/accounts/${dave.address}/history?limit=2&cursor=${encodeURIComponent(p1.nextCursor)}`)).json();
    expect(p2.indexedHash).toBe(p1.indexedHash); // still the first page's snapshot
    expect(p2.items).toHaveLength(1);
    expect(p2.nextCursor).toBeNull();
    const ids = [...p1.items, ...p2.items].map((x: { id: string }) => x.id);
    expect(new Set(ids).size).toBe(3);
    expect([...p1.items, ...p2.items].map((x: { amountWei: string }) => x.amountWei)).toEqual(['30000000000000000', '20000000000000000', '10000000000000000']);

    // now orphan the snapshot block
    const snap = await rpc<string>('evm_snapshot');
    await deposit(dave, '0.5');
    await drain(indexer);
    const p3 = (await app.inject(`/v1/accounts/${dave.address}/history?limit=1`)).json();
    await rpc('evm_revert', [snap]);
    await rpc('anvil_mine', ['0x2']);
    await drain(indexer);
    const r = await app.inject(`/v1/accounts/${dave.address}/history?limit=1&cursor=${encodeURIComponent(p3.nextCursor)}`);
    expect(r.statusCode).toBe(409);
    expect(r.json().code).toBe('CURSOR_REORG');
    await app.close();
  });

  it('20 concurrent submissions of the SAME signed withdrawal from 20 different submitters: exactly one succeeds', async () => {
    const owner = anvilAccount(6);
    const recipient = anvilAccount(7).address;
    await deposit(owner, '10');
    const now = (await pub.getBlock()).timestamp;
    const auth = { owner: owner.address, recipient, amount: parseEther('4'), nonce: 0n, deadline: now + 600n };
    const sig = await signWithdraw(owner, 31337, vault, auth);
    const recipientBefore = await pub.getBalance({ address: recipient });
    const vaultBefore = await pub.getBalance({ address: vault });

    await rpc('evm_setAutomine', [false]);
    const submitters = Array.from({ length: 20 }, (_, i) => anvilAccount(10 + i));
    const hashes = await Promise.all(
      submitters.map((s) => wallet(s).writeContract({ address: vault, abi: vaultAbi, functionName: 'withdraw', args: [auth, sig], account: s, chain: undefined, gas: 200_000n })),
    );
    await rpc('anvil_mine', ['0x1']); // all 20 land in the same block
    await rpc('evm_setAutomine', [true]);
    const receipts = await Promise.all(hashes.map((h) => pub.waitForTransactionReceipt({ hash: h })));
    const success = receipts.filter((r) => r.status === 'success');
    expect(new Set(receipts.map((r) => r.blockNumber)).size).toBe(1);
    expect(success).toHaveLength(1);
    expect((await pub.getBalance({ address: recipient })) - recipientBefore).toBe(parseEther('4'));
    expect(vaultBefore - (await pub.getBalance({ address: vault }))).toBe(parseEther('4'));
    await drain(indexer);
    const withdrawn = (await pool.query(`SELECT count(*)::int AS n FROM events WHERE contract=$1 AND owner=$2 AND kind='withdrawal'`, [vault, owner.address.toLowerCase()])).rows[0].n;
    expect(withdrawn).toBe(1);
    expect(await projected(owner.address)).toEqual(await onchain(owner.address));
    writeEvidence('race-same-signature.json', {
      scenario: '20 concurrent submissions of one signed withdrawal, distinct pre-funded submitters, one block',
      block: Number(receipts[0]!.blockNumber),
      statuses: receipts.map((r) => ({ tx: r.transactionHash, from: r.from, status: r.status, txIndex: r.transactionIndex })),
      successCount: success.length,
      recipientDeltaWei: parseEther('4').toString(),
      emittedWithdrawnEvents: withdrawn,
      ownerOnchain: await onchain(owner.address),
      ownerProjected: await projected(owner.address),
    });
  });

  it('20 DIFFERENT signatures competing for one balance: aggregate payouts never exceed deposits', async () => {
    const owner = anvilAccount(8);
    await deposit(owner, '1');
    const now = (await pub.getBlock()).timestamp;
    // 20 authorizations: nonces 0..9 twice (two recipients), each for 0.3 ETH -> at most 3 can succeed by balance.
    const auths = Array.from({ length: 20 }, (_, i) => ({
      owner: owner.address,
      recipient: (i % 2 === 0 ? anvilAccount(9) : anvilAccount(3)).address,
      amount: parseEther('0.3'),
      nonce: BigInt(Math.floor(i / 2)),
      deadline: now + 600n,
    }));
    const sigs = await Promise.all(auths.map((a) => signWithdraw(owner, 31337, vault, a)));
    await rpc('evm_setAutomine', [false]);
    const hashes = await Promise.all(
      auths.map((a, i) => wallet(anvilAccount(10 + i)).writeContract({ address: vault, abi: vaultAbi, functionName: 'withdraw', args: [a, sigs[i]!], account: anvilAccount(10 + i), chain: undefined, gas: 200_000n })),
    );
    await rpc('anvil_mine', ['0x1']);
    await rpc('evm_setAutomine', [true]);
    const receipts = await Promise.all(hashes.map((h) => pub.waitForTransactionReceipt({ hash: h })));
    const successes = receipts.filter((r) => r.status === 'success').length;
    const paid = BigInt(successes) * parseEther('0.3');
    expect(paid <= parseEther('1')).toBe(true);
    expect(successes).toBeGreaterThanOrEqual(1);
    const oc = await onchain(owner.address);
    expect(BigInt(oc.balance)).toBe(parseEther('1') - paid);
    expect(oc.nonce).toBe(String(successes)); // each success consumed exactly one nonce
    await drain(indexer);
    expect(await projected(owner.address)).toEqual(oc);
    writeEvidence('race-different-signatures.json', {
      scenario: '20 different signed withdrawals (nonces 0..9 x 2 recipients, 0.3 ETH each) against a 1 ETH balance, one block',
      successes,
      paidWei: paid.toString(),
      depositWei: parseEther('1').toString(),
      ownerOnchain: oc,
      ownerProjected: await projected(owner.address),
    });
  });

  it('a reverted transaction has no effect on the projection', async () => {
    const owner = anvilAccount(1);
    const before = await projected(owner.address);
    const now = (await pub.getBlock()).timestamp;
    const auth = { owner: owner.address, recipient: carol.address, amount: parseEther('9999'), nonce: BigInt(before.nonce), deadline: now + 600n };
    const sig = await signWithdraw(owner, 31337, vault, auth);
    const h = await wallet(submitter).writeContract({ address: vault, abi: vaultAbi, functionName: 'withdraw', args: [auth, sig], account: submitter, chain: undefined, gas: 200_000n });
    expect((await pub.waitForTransactionReceipt({ hash: h })).status).toBe('reverted');
    await drain(indexer);
    expect(await projected(owner.address)).toEqual(before);
  });
});

function writeEvidence(name: string, data: unknown) {
  const dir = resolve(import.meta.dirname, '../../evidence/race');
  mkdirSync(dir, { recursive: true });
  writeFileSync(resolve(dir, name), JSON.stringify({ generatedAt: new Date().toISOString(), ...(data as object) }, (_k, v) => (typeof v === 'bigint' ? v.toString() : v), 2));
}
