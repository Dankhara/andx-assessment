import cluster from 'node:cluster';
import { config, readDeployment } from '../config.js';
import { createPool } from '../db/pool.js';
import { log } from '../lib/log.js';
import { buildServer } from './server.js';
import type { Namespace } from '../indexer/types.js';

async function runServer(): Promise<void> {
  const pool = createPool();
  // The API connects with a read-only role; the indexer owns migrations. /health reports
  // not-ready until they are applied.

  // Fixed namespace (performance dataset) or the live deployment, re-read until it exists.
  const fixed: Namespace | null = process.env.NAMESPACE_CONTRACT
    ? { chainId: config.chainId, contract: process.env.NAMESPACE_CONTRACT.toLowerCase() }
    : null;
  let dep = fixed ? null : readDeployment();
  let lastRead = 0;
  const refresh = () => {
    if (fixed || dep || Date.now() - lastRead < 2000) return;
    lastRead = Date.now();
    dep = readDeployment();
  };
  const app = await buildServer({
    pool,
    namespace: () => {
      refresh();
      return fixed ?? (dep ? { chainId: dep.chainId, contract: dep.address } : null);
    },
    deployInfo: () => (dep ? { deployBlock: dep.deployBlock } : null),
    cursorSecret: config.cursorSecret,
    // Requests from one client are spread across workers, so each enforces its share of the limit.
    rateLimitPerMin: Math.ceil(config.rateLimitPerMin / config.apiWorkers),
    staleLagBlocks: config.staleLagBlocks,
    heartbeatStaleMs: config.heartbeatStaleMs,
    logger: true,
  });
  await app.listen({ host: config.apiHost, port: config.apiPort });
  log('info', 'api listening', { port: config.apiPort, worker: cluster.worker?.id ?? 0, poolMax: config.dbPoolMax, namespace: fixed ?? 'deployments.json' });
  const stop = async () => {
    await app.close();
    await pool.end();
    process.exit(0);
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

/** Primary process: one worker per configured CPU, all sharing the port; crashed workers are replaced. */
function runPrimary(workers: number): void {
  let stopping = false;
  for (let i = 0; i < workers; i++) cluster.fork();
  cluster.on('exit', (worker, code, signal) => {
    if (stopping) return;
    log('error', 'api worker exited; replacing it', { worker: worker.id, code, signal });
    setTimeout(() => cluster.fork(), 1000);
  });
  const stop = () => {
    stopping = true;
    for (const w of Object.values(cluster.workers ?? {})) w?.kill('SIGTERM');
    setTimeout(() => process.exit(0), 10_000).unref();
    cluster.on('exit', () => {
      if (Object.keys(cluster.workers ?? {}).length === 0) process.exit(0);
    });
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  log('info', 'api primary started', { workers });
}

if (cluster.isPrimary && config.apiWorkers > 1) {
  runPrimary(config.apiWorkers);
} else {
  runServer().catch((e) => {
    log('error', 'api crashed', { err: (e as Error).stack });
    process.exit(1);
  });
}
