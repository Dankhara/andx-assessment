import { readFileSync, existsSync } from 'node:fs';

function int(name: string, def: number): number {
  const v = process.env[name];
  if (v === undefined || v === '') return def;
  const n = Number(v);
  if (!Number.isInteger(n)) throw new Error(`env ${name} must be an integer`);
  return n;
}

export const config = {
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://andx:andx-local-only@127.0.0.1:5432/andx',
  rpcUrl: process.env.RPC_URL ?? 'http://127.0.0.1:8545',
  chainId: int('CHAIN_ID', 31337),
  deploymentsPath: process.env.DEPLOYMENTS_PATH ?? '/deploy/deployments.json',
  apiPort: int('API_PORT', 8080),
  apiHost: process.env.API_HOST ?? '0.0.0.0',
  /** API processes (Node cluster workers); each has its own DB pool of dbPoolMax connections. */
  apiWorkers: int('API_WORKERS', 1),
  dbPoolMax: int('DB_POOL_MAX', 20),
  dbStatementTimeoutMs: int('DB_STATEMENT_TIMEOUT_MS', 2000),
  rateLimitPerMin: int('RATE_LIMIT_PER_MIN', 30000),
  /** HMAC key for opaque history cursors. Dummy default is test-only. */
  cursorSecret: process.env.CURSOR_SECRET ?? 'local-test-only-cursor-secret',
  batchBlocks: int('INDEXER_BATCH_BLOCKS', 50),
  pollMs: int('INDEXER_POLL_MS', 1000),
  rpcTimeoutMs: int('RPC_TIMEOUT_MS', 3000),
  maxReorgDepth: int('MAX_REORG_DEPTH', 3),
  staleLagBlocks: int('STALE_LAG_BLOCKS', 5),
  heartbeatStaleMs: int('HEARTBEAT_STALE_MS', 15000),
  retryBaseMs: int('RETRY_BASE_MS', 500),
  retryMaxMs: int('RETRY_MAX_MS', 15000),
  retryStaleAfter: int('RETRY_STALE_AFTER_ATTEMPTS', 3),
};

export interface Deployment {
  chainId: number;
  address: `0x${string}`;
  deployBlock: number;
  deployBlockHash: `0x${string}`;
  txHash: `0x${string}`;
}

export function readDeployment(path = config.deploymentsPath): Deployment | null {
  if (!existsSync(path)) return null;
  const d = JSON.parse(readFileSync(path, 'utf8')) as Deployment;
  return { ...d, address: d.address.toLowerCase() as `0x${string}` };
}
