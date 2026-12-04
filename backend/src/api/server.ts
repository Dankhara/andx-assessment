import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify';
import rateLimit from '@fastify/rate-limit';
import type pg from 'pg';
import type { Namespace } from '../indexer/types.js';
import { CursorError, decodeCursor, encodeCursor } from './cursor.js';
import { ReadModel, type StalenessPolicy } from './readModel.js';
import { accountResponse, historyResponse } from './schemas.js';
import { ValidationError, parseAddress, parseHistoryQuery, type RawQuery } from './validation.js';

export interface ApiOptions extends StalenessPolicy {
  pool: pg.Pool;
  /** Resolved per request: the API can start before the contract is deployed. */
  namespace: () => Namespace | null;
  deployInfo?: () => { deployBlock: number } | null;
  cursorSecret: string;
  rateLimitPerMin: number;
  logger?: boolean;
}

function sendError(reply: FastifyReply, status: number, code: string, message: string) {
  return reply.code(status).send({ code, message });
}

const notDeployed = (reply: FastifyReply) => sendError(reply, 503, 'NOT_DEPLOYED', 'contract not deployed yet');
const notIndexed = (reply: FastifyReply) => sendError(reply, 503, 'NOT_INDEXED', 'indexer has not initialized yet');

export async function buildServer(o: ApiOptions): Promise<FastifyInstance> {
  const model = new ReadModel(o.pool, o);
  const app = Fastify({
    logger: o.logger ? { level: 'warn' } : false,
    bodyLimit: 1024,
    routerOptions: { maxParamLength: 100 },
    keepAliveTimeout: 65_000,
  });

  await app.register(rateLimit, {
    max: o.rateLimitPerMin,
    timeWindow: '1 minute',
    errorResponseBuilder: (_req, ctx) => ({ statusCode: 429, code: 'RATE_LIMITED', message: `rate limit ${ctx.max}/min exceeded; retry in ${ctx.after}` }),
  });

  app.setErrorHandler((e: { statusCode?: number; message: string }, _req, reply) => {
    if (e instanceof ValidationError) return sendError(reply, 400, e.code, e.message);
    if (e instanceof CursorError) return sendError(reply, 400, 'INVALID_CURSOR', 'cursor is malformed');
    if (e.statusCode === 429) return sendError(reply, 429, 'RATE_LIMITED', e.message);
    if (e.statusCode && e.statusCode < 500) return sendError(reply, e.statusCode, 'BAD_REQUEST', 'bad request');
    app.log.error(e);
    // Never expose SQL or driver details to clients.
    return sendError(reply, 503, 'UNAVAILABLE', 'temporarily unavailable');
  });
  app.setNotFoundHandler((_req, reply) => sendError(reply, 404, 'NOT_FOUND', 'not found'));

  app.get('/health', async (_req, reply) => {
    const db = await model.databaseReachable();
    const migrations = db ? await model.migrations() : { ok: false, applied: [] as string[] };
    const ns = o.namespace();
    let indexer: Record<string, unknown> = { status: ns ? 'not_started' : 'no_deployment' };
    if (db && migrations.ok && ns) {
      const s = await model.indexerStatus(ns);
      if (s) indexer = { status: s.stale ? 'stale' : 'ok', ...s };
    }
    // Ready means consistent DB reads can be served; indexer staleness is reported, not hidden.
    const ready = db && migrations.ok;
    return reply.code(ready ? 200 : 503).send({ ready, db: db ? 'ok' : 'down', migrations, namespace: ns, indexer });
  });

  app.get('/v1/config', async (_req, reply) => {
    const ns = o.namespace();
    if (!ns) return notDeployed(reply);
    return { chainId: ns.chainId, contract: ns.contract, deployBlock: o.deployInfo?.()?.deployBlock ?? null };
  });

  app.get<{ Params: { address: string } }>('/v1/accounts/:address', { schema: { response: { 200: accountResponse } } }, async (req, reply) => {
    const owner = parseAddress(req.params.address);
    const ns = o.namespace();
    if (!ns) return notDeployed(reply);
    return (await model.account(ns, owner)) ?? notIndexed(reply);
  });

  app.get<{ Params: { address: string }; Querystring: RawQuery }>('/v1/accounts/:address/history', { schema: { response: { 200: historyResponse } } }, async (req, reply) => {
    const owner = parseAddress(req.params.address);
    const { limit, cursor } = parseHistoryQuery(req.query);
    const ns = o.namespace();
    if (!ns) return notDeployed(reply);

    const cur = cursor === null ? null : decodeCursor(cursor, o.cursorSecret);
    if (cur && (cur.owner !== owner || cur.chainId !== ns.chainId || cur.contract !== ns.contract)) {
      return sendError(reply, 400, 'INVALID_CURSOR', 'cursor belongs to a different account or deployment');
    }

    const continuation = cur && { snapshot: { block: cur.snapBlock, hash: cur.snapHash }, after: { blockNumber: cur.b, txIndex: cur.t, logIndex: cur.l } };
    const page = await model.historyPage(ns, owner, limit, continuation);
    if (page.kind === 'not-indexed') return notIndexed(reply);
    if (page.kind === 'snapshot-reorged') {
      return sendError(reply, 409, 'CURSOR_REORG', 'the snapshot this cursor belongs to is no longer canonical; restart pagination');
    }

    const last = page.items[page.items.length - 1];
    const nextCursor =
      page.hasMore && last
        ? encodeCursor(
            {
              v: 1,
              owner,
              chainId: ns.chainId,
              contract: ns.contract,
              snapBlock: page.snapshot.block,
              snapHash: page.snapshot.hash,
              b: last.blockNumber,
              t: last.transactionIndex,
              l: last.logIndex,
            },
            o.cursorSecret,
          )
        : null;
    return { items: page.items, nextCursor, indexedBlock: page.snapshot.block, indexedHash: page.snapshot.hash };
  });

  return app;
}
