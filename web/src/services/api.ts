export interface Account {
  address: string;
  balanceWei: string;
  nonce: string;
  indexedBlock: number;
  indexedHash: string;
  chainHead: number;
  stale: boolean;
}
export interface HistoryItem {
  id: string;
  kind: 'deposit' | 'withdrawal';
  owner: string;
  recipient: string | null;
  amountWei: string;
  nonce: string | null;
  blockNumber: number;
  blockHash: string;
  transactionHash: string;
  transactionIndex: number;
  logIndex: number;
}
export interface HistoryPage {
  items: HistoryItem[];
  nextCursor: string | null;
  indexedBlock: number;
  indexedHash: string;
}
export interface ApiConfig {
  chainId: number;
  contract: `0x${string}`;
  deployBlock: number | null;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(`${status} ${code}`);
  }
}

export class Api {
  constructor(private readonly base = '') {}
  private async get<T>(path: string): Promise<T> {
    const r = await fetch(this.base + path, { headers: { accept: 'application/json' } });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new ApiError(r.status, (body as { code?: string }).code ?? 'HTTP_ERROR');
    return body as T;
  }
  config() {
    return this.get<ApiConfig>('/v1/config');
  }
  account(a: string) {
    return this.get<Account>(`/v1/accounts/${a}`);
  }
  history(a: string, cursor?: string | null, limit = 10) {
    return this.get<HistoryPage>(`/v1/accounts/${a}/history?limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
  }
}
