export const isAbortError = (e: unknown) => (e as Error | null)?.name === 'AbortError';
