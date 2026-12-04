/**
 * Scheduler benchmark. Prints one JSON document to stdout.
 * Run with --expose-gc so heap numbers are taken after a full GC.
 * Seeded inputs; operation counts are reported exactly as executed.
 */
import os from 'node:os';
import { IndexedPriorityQueue } from '../src/scheduler/IndexedPriorityQueue.js';
import { mulberry32 } from '../src/lib/prng.js';

const SEED = 20261204;
const gc = (globalThis as { gc?: () => void }).gc;
const heap = () => {
  gc?.();
  return process.memoryUsage().heapUsed;
};
const ms = (t: bigint) => Number(process.hrtime.bigint() - t) / 1e6;

function scenario(n: number, ops: number) {
  const rnd = mulberry32(SEED + n);
  const q = new IndexedPriorityQueue();
  const h0 = heap();
  let t = process.hrtime.bigint();
  for (let i = 0; i < n; i++) q.upsert({ id: `job-${i}`, dueMs: Math.floor(rnd() * 1e9), priority: Math.floor(rnd() * 10) });
  const insertMs = ms(t);
  const hLive = heap();
  let reschedules = 0;
  let cancels = 0;
  let reinserts = 0;
  let peak = hLive;
  t = process.hrtime.bigint();
  for (let i = 0; i < ops; i++) {
    const id = `job-${Math.floor(rnd() * n)}`;
    if (rnd() < 0.7) {
      q.upsert({ id, dueMs: Math.floor(rnd() * 1e9), priority: Math.floor(rnd() * 10) });
      reschedules++;
    } else if (q.cancel(id)) {
      cancels++;
      q.upsert({ id, dueMs: Math.floor(rnd() * 1e9), priority: 0 });
      reinserts++;
    }
    if (i % 20000 === 0) peak = Math.max(peak, process.memoryUsage().heapUsed);
  }
  const mutateMs = ms(t);
  t = process.hrtime.bigint();
  let popped = 0;
  while (q.size() > 0) popped += q.popDue(Number.MAX_SAFE_INTEGER, 1000).length;
  const drainMs = ms(t);
  q.assertInvariants();
  return {
    liveEntries: n,
    insert: { ops: n, ms: +insertMs.toFixed(1), nsPerOp: Math.round((insertMs * 1e6) / n) },
    mutate: { ops, reschedules, cancels, reinserts, ms: +mutateMs.toFixed(1), nsPerOp: Math.round((mutateMs * 1e6) / ops) },
    drain: { popped, ms: +drainMs.toFixed(1) },
    heapBytesForLiveEntries: hLive - h0,
    bytesPerEntry: Math.round((hLive - h0) / n),
    peakHeapUsedBytes: peak,
  };
}

function churn(updates: number) {
  const q = new IndexedPriorityQueue();
  const samples: Array<{ updates: number; heapUsed: number; size: number }> = [];
  for (let i = 0; i < updates; i++) {
    q.upsert({ id: `hot-${i % 10}`, dueMs: (i * 7919) % 100000, priority: i % 10 });
    if ((i + 1) % (updates / 5) === 0) samples.push({ updates: i + 1, heapUsed: heap(), size: q.size() });
  }
  return { ids: 10, updates, samples, growthBytesFirstToLast: samples.at(-1)!.heapUsed - samples[0]!.heapUsed };
}

const out = {
  seed: SEED,
  node: process.version,
  hardware: { cpu: os.cpus()[0]?.model, cores: os.cpus().length, memBytes: os.totalmem(), platform: `${os.platform()} ${os.arch()}`, note: 'inside Docker Desktop VM' },
  gcExposed: !!gc,
  results: [scenario(10_000, 100_000), scenario(100_000, 100_000)],
  churn: churn(1_000_000),
};
console.log(JSON.stringify(out, null, 2));
