import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Opaque history cursor = base64url(JSON payload) + "." + base64url(HMAC-SHA256(payload)).
 * The payload pins: account scope, namespace, snapshot (block number + hash) and the keyset
 * boundary (blockNumber, txIndex, logIndex) of the last item returned.
 * The HMAC stops clients from fabricating boundaries/snapshots; the data is public anyway, so
 * the MAC is about structural integrity, not secrecy.
 */
export interface CursorPayload {
  v: 1;
  owner: string;
  chainId: number;
  contract: string;
  snapBlock: number;
  snapHash: string;
  b: number; // boundary blockNumber
  t: number; // boundary txIndex
  l: number; // boundary logIndex
}

export class CursorError extends Error {}

const b64 = (b: Buffer) => b.toString('base64url');

export function encodeCursor(p: CursorPayload, secret: string): string {
  const body = Buffer.from(JSON.stringify(p), 'utf8');
  const mac = createHmac('sha256', secret).update(body).digest();
  return `${b64(body)}.${b64(mac)}`;
}

const HASH_RE = /^0x[0-9a-f]{64}$/;
const ADDR_RE = /^0x[0-9a-f]{40}$/;
const isNat = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0;

export function decodeCursor(s: string, secret: string): CursorPayload {
  if (s.length > 600 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(s)) throw new CursorError('malformed');
  const [bodyB64, macB64] = s.split('.') as [string, string];
  const body = Buffer.from(bodyB64, 'base64url');
  const mac = Buffer.from(macB64, 'base64url');
  const expect = createHmac('sha256', secret).update(body).digest();
  if (mac.length !== expect.length || !timingSafeEqual(mac, expect)) throw new CursorError('bad signature');
  let p: unknown;
  try {
    p = JSON.parse(body.toString('utf8'));
  } catch {
    throw new CursorError('malformed');
  }
  const o = p as Record<string, unknown>;
  if (
    typeof o !== 'object' || o === null || o.v !== 1 ||
    typeof o.owner !== 'string' || !ADDR_RE.test(o.owner) ||
    typeof o.contract !== 'string' || !ADDR_RE.test(o.contract) ||
    !isNat(o.chainId) || !isNat(o.snapBlock) || typeof o.snapHash !== 'string' || !HASH_RE.test(o.snapHash) ||
    !isNat(o.b) || !isNat(o.t) || !isNat(o.l) || o.b > o.snapBlock
  ) {
    throw new CursorError('malformed');
  }
  return o as unknown as CursorPayload;
}
