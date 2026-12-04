/** First line of an error message, without URLs, capped in length: safe to persist and log. */
export function errorSummary(e: unknown, max = 200): string {
  const first = String((e as Error)?.message ?? e).split('\n')[0] ?? '';
  return first.replace(/https?:\/\/\S+/g, '<url>').slice(0, max);
}

export type RpcFailureKind = 'timeout' | 'rate_limited' | 'connection_refused' | 'inconsistent_response' | 'rpc_error';

/** Coarse category of an RPC failure: the only detail exposed through public status endpoints. */
export function classifyRpcError(e: unknown): RpcFailureKind {
  const name = (e as Error)?.name ?? '';
  const msg = String((e as Error)?.message ?? e).toLowerCase();
  if (name === 'InconsistentResponseError') return 'inconsistent_response';
  if (name === 'TimeoutError' || msg.includes('took too long') || msg.includes('timeout')) return 'timeout';
  if ((e as { status?: number })?.status === 429 || msg.includes('429')) return 'rate_limited';
  if (msg.includes('econnrefused') || msg.includes('fetch failed')) return 'connection_refused';
  return 'rpc_error';
}
