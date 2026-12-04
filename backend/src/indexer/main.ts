import { setTimeout as sleep } from 'node:timers/promises';
import { config, readDeployment } from '../config.js';
import { createPool } from '../db/pool.js';
import { migrate } from '../db/migrate.js';
import { log } from '../lib/log.js';
import { Indexer } from './indexer.js';
import { ViemChainSource } from './source.js';
import { Store } from './store.js';
import { acquireWriterLease } from './lease.js';

async function main(): Promise<void> {
  const pool = createPool(config.databaseUrl, 4);
  await migrate(pool);

  let dep = readDeployment();
  while (!dep) {
    log('info', 'waiting for deployments.json (run `make seed`)', { path: config.deploymentsPath });
    await sleep(2000);
    dep = readDeployment();
  }
  if (dep.chainId !== config.chainId) throw new Error(`deployment chainId ${dep.chainId} != CHAIN_ID ${config.chainId}`);
  const ns = { chainId: dep.chainId, contract: dep.address };
  const store = new Store(pool, ns);
  const source = new ViemChainSource(config.rpcUrl, dep.address, config.rpcTimeoutMs);

  // Single writer: hold a session-level advisory lock for the process lifetime. A second instance
  // blocks here as a hot standby; if this process dies its session ends and the lock is released.
  const lease = await acquireWriterLease(pool, ns, (msg) => log('info', msg, ns));

  // Base header (block before deployment) anchors the stored hash chain.
  const base = await source.getHeader(dep.deployBlock - 1);
  await store.initCheckpoint(base, dep.deployBlock);

  const indexer = new Indexer(store, source, {
    batchBlocks: config.batchBlocks,
    maxReorgDepth: config.maxReorgDepth,
    staleLagBlocks: config.staleLagBlocks,
    retryBaseMs: config.retryBaseMs,
    retryMaxMs: config.retryMaxMs,
    retryStaleAfter: config.retryStaleAfter,
  });
  await indexer.recover();
  log('info', 'indexer started', { ...ns, rpc: config.rpcUrl, deployBlock: dep.deployBlock });

  let stopping = false;
  for (const sig of ['SIGTERM', 'SIGINT'] as const) {
    process.on(sig, () => {
      log('info', 'shutdown requested; finishing current tick', { sig });
      stopping = true;
    });
  }

  while (!stopping) {
    let delay = config.pollMs;
    try {
      lease.assertHeld();
    } catch (e) {
      log('error', 'writer lease lost; exiting so the supervisor restarts us', { err: (e as Error).message });
      process.exit(1);
    }
    try {
      const out = await indexer.tick();
      if (out.kind === 'committed' || out.kind === 'reorg' || out.kind === 'chain-moved') delay = 0;
      else if (out.kind === 'waiting-retry') delay = Math.min(out.dueInMs, config.pollMs);
      else if (out.kind === 'halted') delay = 5000;
    } catch (e) {
      log('error', 'tick failed', { err: (e as Error).message });
      delay = 2000;
    }
    if (delay > 0) await sleep(delay);
  }
  await lease.release();
  await pool.end();
  log('info', 'indexer stopped cleanly');
}

main().catch((e) => {
  log('error', 'indexer crashed', { err: (e as Error).stack });
  process.exit(1);
});
