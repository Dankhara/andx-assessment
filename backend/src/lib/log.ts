/** Structured JSON logs on stdout (one object per line) so lag/retry/rollback are greppable. */
export type Level = 'debug' | 'info' | 'warn' | 'error';
const quiet = process.env.LOG_LEVEL === 'silent';
export function log(level: Level, msg: string, fields: Record<string, unknown> = {}): void {
  if (quiet || (level === 'debug' && process.env.LOG_LEVEL !== 'debug')) return;
  const line = JSON.stringify({ t: new Date().toISOString(), level, msg, ...fields }, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
  (level === 'error' || level === 'warn' ? process.stderr : process.stdout).write(line + '\n');
}
