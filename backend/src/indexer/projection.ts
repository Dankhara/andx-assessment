import type pg from 'pg';
import { ProjectionConflictError, type ChainEvent, type Namespace } from './types.js';

/**
 * Applies one canonical event to the account projection (dir = 1), or exactly reverses it (dir = -1).
 * Any transition the projection cannot explain raises ProjectionConflictError instead of being ignored.
 */
export async function applyEvent(c: pg.PoolClient, namespace: Namespace, e: ChainEvent, dir: 1 | -1): Promise<void> {
  const ns = [namespace.chainId, namespace.contract, e.owner];
  if (e.kind === 'deposit') {
    if (dir === 1) {
      await c.query(
        `INSERT INTO accounts(chain_id, contract, owner, balance_wei, nonce) VALUES ($1,$2,$3,$4,0)
         ON CONFLICT (chain_id, contract, owner) DO UPDATE SET balance_wei = accounts.balance_wei + EXCLUDED.balance_wei`,
        [...ns, e.amountWei],
      );
    } else {
      const r = await c.query(
        `UPDATE accounts SET balance_wei = balance_wei - $4 WHERE chain_id=$1 AND contract=$2 AND owner=$3 AND balance_wei >= $4`,
        [...ns, e.amountWei],
      );
      if (r.rowCount !== 1) throw new ProjectionConflictError(`cannot undo deposit ${e.txHash}`);
    }
  } else {
    // A withdrawal must consume exactly the next nonce and must be covered by the projected balance.
    const r =
      dir === 1
        ? await c.query(
            `UPDATE accounts SET balance_wei = balance_wei - $4, nonce = nonce + 1
              WHERE chain_id=$1 AND contract=$2 AND owner=$3 AND nonce = $5 AND balance_wei >= $4`,
            [...ns, e.amountWei, e.nonce],
          )
        : await c.query(
            `UPDATE accounts SET balance_wei = balance_wei + $4, nonce = nonce - 1
              WHERE chain_id=$1 AND contract=$2 AND owner=$3 AND nonce = $5 + 1`,
            [...ns, e.amountWei, e.nonce],
          );
    if (r.rowCount !== 1) throw new ProjectionConflictError(`withdrawal ${e.txHash} nonce ${e.nonce} conflicts with projection (dir ${dir})`);
  }
}
