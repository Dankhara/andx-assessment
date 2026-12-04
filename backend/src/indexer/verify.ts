import { comparePosition, type ChainEvent, type Header } from './types.js';

/** Response was internally inconsistent (e.g. a log whose blockHash is not the header we fetched). */
export class InconsistentResponseError extends Error {
  override name = 'InconsistentResponseError';
}

/** The chain moved while we were reading it; not an RPC fault, just re-plan on the next tick. */
export class ChainMovedError extends Error {
  override name = 'ChainMovedError';
}

/** Each header must link to the previous one, starting from the committed checkpoint hash. */
export function assertHeaderChain(headers: Header[], checkpointHash: string): void {
  let prevHash = checkpointHash;
  for (const h of headers) {
    if (h.parentHash !== prevHash) throw new ChainMovedError(`parent mismatch at ${h.number}`);
    prevHash = h.hash;
  }
}

/**
 * Returns the logs in canonical order, verified against the headers about to be committed.
 * Every log must belong to one of those exact headers. Identical duplicates are dropped; the same
 * identity with different content means the response cannot be trusted.
 */
export function verifiedEvents(raw: ChainEvent[], headers: Header[]): ChainEvent[] {
  const byNumber = new Map(headers.map((h) => [h.number, h]));
  const unique = new Map<string, ChainEvent>();
  for (const ev of raw) {
    const h = byNumber.get(ev.blockNumber);
    if (!h) throw new InconsistentResponseError(`log for block ${ev.blockNumber} outside the requested range`);
    if (h.hash !== ev.blockHash) throw new InconsistentResponseError(`log blockHash ${ev.blockHash} != header ${h.hash} at ${h.number}`);
    const key = `${ev.blockHash}:${ev.txHash}:${ev.logIndex}`;
    const prior = unique.get(key);
    if (prior && JSON.stringify(prior) !== JSON.stringify(ev)) throw new InconsistentResponseError(`conflicting duplicate log ${key}`);
    unique.set(key, ev);
  }
  return [...unique.values()].sort(comparePosition);
}
