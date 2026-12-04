/**
 * Reconnect-burst model (discrete-time simulation, 10 ms ticks): N clients lose the API during an
 * outage and all try to reconnect. Compares (a) fixed immediate retry every 100 ms with
 * (b) bounded exponential backoff with full jitter. The server recovers at T=10 s and can accept
 * CAPACITY requests per 100 ms; excess requests fail and are retried by the client policy.
 * Also demonstrates the "multiplied retry loops" bug: each timer/connectivity callback starting its
 * own loop instead of sharing one per client.
 * This is a MODEL (no real sockets) - labelled as such in the evidence.
 */
import { mulberry32 } from '../lib/prng.js';

const N = Number(process.env.CLIENTS ?? 1000);
const RECOVER_MS = 10_000;
const END_MS = 40_000;
const CAPACITY_PER_100MS = Number(process.env.CAPACITY ?? 50);
const TICK = 10;

type Policy = 'immediate' | 'backoff-jitter' | 'immediate-duplicated-loops';

function simulate(policy: Policy, seed = 7) {
  const rnd = mulberry32(seed);
  // outage starts at 0 with clients detecting it spread over the first second
  const next = Array.from({ length: N }, () => Math.floor(rnd() * 1000));
  const attempts = new Array(N).fill(0);
  const loops = policy === 'immediate-duplicated-loops' ? 3 : 1; // e.g. online event + timer + visibility
  const connectedAt = new Array<number | null>(N).fill(null);
  const perSecond: Array<{ s: number; requests: number; accepted: number }> = [];
  let total = 0;
  let bucket = { s: 0, requests: 0, accepted: 0 };
  let windowLeft = CAPACITY_PER_100MS;
  for (let t = 0; t < END_MS; t += TICK) {
    if (t % 100 === 0) windowLeft = CAPACITY_PER_100MS;
    if (t % 1000 === 0 && t > 0) {
      perSecond.push(bucket);
      bucket = { s: t / 1000, requests: 0, accepted: 0 };
    }
    for (let c = 0; c < N; c++) {
      if (connectedAt[c] !== null || next[c]! > t) continue;
      for (let l = 0; l < loops; l++) {
        total++;
        bucket.requests++;
        attempts[c]++;
        const ok = t >= RECOVER_MS && windowLeft > 0;
        if (ok) {
          windowLeft--;
          bucket.accepted++;
          connectedAt[c] = t;
          break;
        }
      }
      if (connectedAt[c] !== null) continue;
      if (policy === 'backoff-jitter') {
        const cap = Math.min(8_000, 250 * 2 ** Math.min(attempts[c]!, 10)); // bounded
        next[c] = t + Math.max(TICK, Math.floor(rnd() * cap)); // full jitter
      } else {
        next[c] = t + 100;
      }
    }
  }
  perSecond.push(bucket);
  const done = connectedAt.filter((x): x is number => x !== null).sort((a, b) => a - b);
  return {
    policy,
    clients: N,
    totalRequests: total,
    requestsDuringOutage: perSecond.filter((b) => b.s < RECOVER_MS / 1000).reduce((a, b) => a + b.requests, 0),
    peakRequestsPerSecond: Math.max(...perSecond.map((b) => b.requests)),
    reconnected: done.length,
    p50ReconnectMs: done[Math.floor(done.length * 0.5)] ?? null,
    p99ReconnectMs: done[Math.floor(done.length * 0.99)] ?? null,
    perSecond,
  };
}

console.log(
  JSON.stringify(
    {
      kind: 'MODEL (simulated clients, no real sockets)',
      params: { clients: N, outageEndsMs: RECOVER_MS, serverCapacityPer100ms: CAPACITY_PER_100MS, tickMs: TICK, horizonMs: END_MS },
      results: (['immediate', 'backoff-jitter', 'immediate-duplicated-loops'] as Policy[]).map((p) => simulate(p)),
    },
    null,
    2,
  ),
);
