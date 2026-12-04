const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const LIMIT_RE = /^[0-9]{1,3}$/;

export const DEFAULT_HISTORY_LIMIT = 50;
export const MAX_HISTORY_LIMIT = 100;

export class ValidationError extends Error {
  constructor(
    readonly code: 'INVALID_ADDRESS' | 'INVALID_LIMIT' | 'INVALID_QUERY',
    message: string,
  ) {
    super(message);
  }
}

/** Accepts any-case 20-byte hex and returns the lowercase form used for storage and comparison. */
export function parseAddress(raw: string): string {
  if (!ADDRESS_RE.test(raw)) throw new ValidationError('INVALID_ADDRESS', 'address must be 0x + 40 hex chars');
  return raw.toLowerCase();
}

export type RawQuery = Record<string, string | string[] | undefined>;

export function parseHistoryQuery(q: RawQuery): { limit: number; cursor: string | null } {
  for (const key of Object.keys(q)) {
    if (key !== 'limit' && key !== 'cursor') throw new ValidationError('INVALID_QUERY', 'unknown parameter');
  }
  const { limit, cursor } = q;
  if (Array.isArray(limit) || Array.isArray(cursor)) throw new ValidationError('INVALID_QUERY', 'repeated parameter');
  return { limit: limit === undefined ? DEFAULT_HISTORY_LIMIT : parseLimit(limit), cursor: cursor ?? null };
}

function parseLimit(raw: string): number {
  const n = LIMIT_RE.test(raw) ? Number(raw) : NaN;
  if (!(n >= 1 && n <= MAX_HISTORY_LIMIT)) {
    throw new ValidationError('INVALID_LIMIT', `limit must be an integer 1..${MAX_HISTORY_LIMIT}`);
  }
  return n;
}
