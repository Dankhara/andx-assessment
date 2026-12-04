import type { Api } from './api';
import type { Address, Receipt } from './wallet';

const POLL_MS = 500;

const abortError = () => new DOMException('aborted', 'AbortError');

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => (clearTimeout(t), reject(abortError())), { once: true });
  });
}

/**
 * Resolves 'indexed' once the API has indexed the receipt's block AND lists the transaction in the
 * owner's history; 'timeout' otherwise. Transient API errors are retried until the deadline.
 */
export async function waitUntilIndexed(api: Api, owner: Address, receipt: Receipt, signal: AbortSignal, timeoutMs: number): Promise<'indexed' | 'timeout'> {
  const deadline = Date.now() + timeoutMs;
  const tx = receipt.transactionHash.toLowerCase();
  while (Date.now() < deadline) {
    if (signal.aborted) throw abortError();
    try {
      const [account, page] = await Promise.all([api.account(owner), api.history(owner, null, 20)]);
      if (account.indexedBlock >= receipt.blockNumber && page.items.some((x) => x.transactionHash.toLowerCase() === tx)) return 'indexed';
    } catch {
      // The API may be briefly unavailable; keep polling until the deadline.
    }
    await sleep(POLL_MS, signal);
  }
  return 'timeout';
}
