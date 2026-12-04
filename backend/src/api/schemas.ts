/**
 * Response schemas: Fastify compiles them into dedicated serializers (faster than JSON.stringify),
 * and they guarantee that no field outside the documented shape is ever sent.
 */
const str = { type: 'string' } as const;
const int = { type: 'integer' } as const;
const nullableStr = { type: ['string', 'null'] } as const;

const object = (properties: Record<string, unknown>) => ({
  type: 'object',
  additionalProperties: false,
  required: Object.keys(properties),
  properties,
});

export const accountResponse = object({
  address: str,
  balanceWei: str,
  nonce: str,
  indexedBlock: int,
  indexedHash: str,
  chainHead: int,
  stale: { type: 'boolean' },
});

const historyItem = object({
  id: str,
  kind: { type: 'string', enum: ['deposit', 'withdrawal'] },
  owner: str,
  recipient: nullableStr,
  amountWei: str,
  nonce: nullableStr,
  blockNumber: int,
  blockHash: str,
  transactionHash: str,
  transactionIndex: int,
  logIndex: int,
});

export const historyResponse = object({
  items: { type: 'array', items: historyItem },
  nextCursor: nullableStr,
  indexedBlock: int,
  indexedHash: str,
});
