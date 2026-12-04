import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type pg from 'pg';

const DIR = resolve(import.meta.dirname, 'migrations');
export const EXPECTED_MIGRATIONS = readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort();

/** Applies pending migrations in order, each in its own transaction, serialized by an advisory lock. */
export async function migrate(pool: pg.Pool): Promise<string[]> {
  const c = await pool.connect();
  const applied: string[] = [];
  try {
    await c.query('SELECT pg_advisory_lock(7310001)');
    await c.query('CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    const done = new Set((await c.query<{ version: string }>('SELECT version FROM schema_migrations')).rows.map((r) => r.version));
    for (const f of EXPECTED_MIGRATIONS) {
      if (done.has(f)) continue;
      await c.query('BEGIN');
      try {
        await c.query(readFileSync(resolve(DIR, f), 'utf8'));
        await c.query('INSERT INTO schema_migrations(version) VALUES ($1)', [f]);
        await c.query('COMMIT');
        applied.push(f);
      } catch (e) {
        await c.query('ROLLBACK');
        throw e;
      }
    }
  } finally {
    await c.query('SELECT pg_advisory_unlock(7310001)').catch(() => {});
    c.release();
  }
  return applied;
}

export async function migrationsComplete(pool: pg.Pool): Promise<{ ok: boolean; applied: string[] }> {
  try {
    const r = await pool.query<{ version: string }>('SELECT version FROM schema_migrations ORDER BY version');
    const applied = r.rows.map((x) => x.version);
    return { ok: EXPECTED_MIGRATIONS.every((m) => applied.includes(m)), applied };
  } catch {
    return { ok: false, applied: [] };
  }
}
