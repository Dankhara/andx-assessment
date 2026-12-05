/**
 * Withdrawal deadline in chain seconds. The base is the later of the latest block time and the
 * local clock: on a chain that only mines on demand (anvil), the latest block can be far in the
 * past, and "latest block + N minutes" would already be expired when the next block is mined.
 */
export function withdrawDeadline(latestBlockTimestamp: bigint, nowMs: number, minutes: number): bigint {
  const wallClock = BigInt(Math.floor(nowMs / 1000));
  const base = latestBlockTimestamp > wallClock ? latestBlockTimestamp : wallClock;
  return base + BigInt(minutes * 60);
}
