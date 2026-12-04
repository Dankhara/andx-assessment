/**
 * JSON-lines adapter for `make dsa`.
 * stdin: one operation per line; stdout: exactly one JSON result per line; diagnostics -> stderr.
 * Ops: {"op":"upsert","entry":{...}} {"op":"cancel","id":"x"} {"op":"peek"}
 *      {"op":"popDue","nowMs":n,"limit":k} {"op":"size"}
 */
import { createInterface } from 'node:readline';
import { IndexedPriorityQueue, InvalidInputError } from '../scheduler/IndexedPriorityQueue.js';

const INVALID = { error: 'INVALID_INPUT' } as const;

export function handleLine(q: IndexedPriorityQueue, line: string): unknown {
  let msg: unknown;
  try {
    msg = JSON.parse(line);
  } catch {
    return INVALID;
  }
  if (typeof msg !== 'object' || msg === null || Array.isArray(msg)) return INVALID;
  const m = msg as Record<string, unknown>;
  const has = (...k: string[]) => Object.keys(m).length === k.length + 1 && k.every((x) => x in m);
  try {
    switch (m.op) {
      case 'upsert':
        if (!has('entry')) return INVALID;
        return q.upsert(m.entry);
      case 'cancel':
        if (!has('id')) return INVALID;
        return q.cancel(m.id);
      case 'peek':
        if (!has()) return INVALID;
        return q.peek();
      case 'popDue':
        if (!has('nowMs', 'limit')) return INVALID;
        return q.popDue(m.nowMs, m.limit);
      case 'size':
        if (!has()) return INVALID;
        return q.size();
      default:
        return INVALID;
    }
  } catch (e) {
    if (e instanceof InvalidInputError) return INVALID;
    process.stderr.write(`adapter: unexpected error ${(e as Error).stack}\n`);
    return INVALID;
  }
}

async function main(): Promise<void> {
  const q = new IndexedPriorityQueue();
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const raw of rl) {
    const line = raw.trim();
    if (line === '') continue; // blank lines carry no operation
    process.stdout.write(JSON.stringify(handleLine(q, line)) + '\n');
  }
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop()!)) {
  main().catch((e) => {
    process.stderr.write(String(e) + '\n');
    process.exit(1);
  });
}
