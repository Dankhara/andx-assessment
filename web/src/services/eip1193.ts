export interface Eip1193Provider {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
  on?(event: string, fn: (...a: unknown[]) => void): void;
  removeListener?(event: string, fn: (...a: unknown[]) => void): void;
}

export class ProviderRpcError extends Error {
  constructor(
    message: string,
    readonly code: number,
  ) {
    super(message);
  }
}

/** EIP-1193 4001 = user rejected the request. */
export const isUserRejection = (e: unknown) =>
  typeof e === 'object' && e !== null && ((e as { code?: number }).code === 4001 || /user (rejected|denied)/i.test(String((e as Error).message)));
