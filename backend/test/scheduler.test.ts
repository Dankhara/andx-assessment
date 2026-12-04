import { describe, it, expect } from 'vitest';
import { IndexedPriorityQueue, compareEntries, type Entry } from '../src/scheduler/IndexedPriorityQueue.js';
import { mulberry32 } from '../src/lib/prng.js';
import { writeFileSync, mkdirSync } from 'node:fs';

const e = (id: string, dueMs: number, priority = 0): Entry => ({ id, dueMs, priority });

function filled(entries: Entry[]): IndexedPriorityQueue {
  const q = new IndexedPriorityQueue();
  for (const x of entries) q.upsert(x);
  q.assertInvariants();
  return q;
}

describe('IndexedPriorityQueue: targeted cases', () => {
  it('empty queue', () => {
    const q = new IndexedPriorityQueue();
    expect(q.peek()).toBeNull();
    expect(q.size()).toBe(0);
    expect(q.popDue(Number.MAX_SAFE_INTEGER, 1000)).toEqual([]);
    expect(q.cancel('nope')).toBe(false);
  });

  it('orders by dueMs, then priority, then ASCII id', () => {
    const q = filled([e('b', 10, 1), e('a', 10, 1), e('c', 10, 0), e('Z', 10, 1), e('d', 5, 9)]);
    expect(q.popDue(100, 10).map((x) => x.id)).toEqual(['d', 'c', 'Z', 'a', 'b']); // 'Z'(0x5a) < 'a'(0x61)
  });

  it('priority change both directions (earlier and later)', () => {
    const q = filled([e('a', 10), e('b', 20), e('c', 30), e('d', 40)]);
    q.upsert(e('d', 1)); // move up to root
    q.assertInvariants();
    expect(q.peek()!.id).toBe('d');
    q.upsert(e('d', 100)); // move down to last
    q.assertInvariants();
    expect(q.peek()!.id).toBe('a');
    q.upsert(e('a', 10, 5)); // same due, worse priority than nobody else at 10 -> still root
    q.upsert(e('b', 10, 0)); // b moves earlier, ties on due with a, wins on priority
    q.assertInvariants();
    expect(q.popDue(1000, 10).map((x) => x.id)).toEqual(['b', 'a', 'c', 'd']);
  });

  it('cancel root, middle and last', () => {
    const ids = Array.from({ length: 15 }, (_, i) => e(`n${String(i).padStart(2, '0')}`, i * 10));
    const q = filled(ids);
    expect(q.cancel('n00')).toBe(true); // root
    q.assertInvariants();
    expect(q.cancel('n07')).toBe(true); // middle
    q.assertInvariants();
    const lastId = q.toSortedArray().at(-1)!.id;
    expect(q.cancel('n14')).toBe(true); // last in order (and a leaf)
    q.assertInvariants();
    expect(lastId).toBe('n14');
    expect(q.cancel('n14')).toBe(false); // already gone
    expect(q.size()).toBe(12);
    expect(q.popDue(1e9, 1000).map((x) => x.id)).not.toContain('n07');
  });

  it('reinsertion after cancel and after pop', () => {
    const q = filled([e('a', 1), e('b', 2)]);
    q.cancel('a');
    q.upsert(e('a', 3));
    q.assertInvariants();
    expect(q.popDue(2, 10)).toEqual([e('b', 2)]);
    q.upsert(e('b', 0));
    expect(q.popDue(5, 10).map((x) => x.id)).toEqual(['b', 'a']);
  });

  it('equal due times and inclusive due boundary', () => {
    const q = filled([e('x', 50, 2), e('y', 50, 1), e('z', 51, 0)]);
    expect(q.popDue(49, 10)).toEqual([]);
    expect(q.popDue(50, 10).map((x) => x.id)).toEqual(['y', 'x']); // dueMs == nowMs is due
    expect(q.size()).toBe(1);
  });

  it('popDue respects limit and limit 0', () => {
    const q = filled([e('a', 1), e('b', 1), e('c', 1)]);
    expect(q.popDue(10, 0)).toEqual([]);
    expect(q.popDue(10, 2).map((x) => x.id)).toEqual(['a', 'b']);
    expect(q.size()).toBe(1);
  });

  it('repeated upsert of one id keeps one live entry', () => {
    const q = new IndexedPriorityQueue();
    for (let i = 0; i < 1000; i++) {
      q.upsert(e('same', (i * 7919) % 1000, i % 10));
      q.assertInvariants();
    }
    expect(q.size()).toBe(1);
    expect(q.peek()).toEqual(e('same', (999 * 7919) % 1000, 9));
  });

  it('invalid input is rejected and state is unchanged', () => {
    const q = filled([e('a', 5, 1)]);
    const bad: unknown[] = [
      { id: 'x', dueMs: -1, priority: 0 },
      { id: 'x', dueMs: 1.5, priority: 0 },
      { id: 'x', dueMs: Number.MAX_SAFE_INTEGER + 1, priority: 0 },
      { id: 'x', dueMs: '5', priority: 0 },
      { id: 'x', dueMs: 5, priority: 10 },
      { id: 'x', dueMs: 5, priority: -1 },
      { id: '', dueMs: 5, priority: 0 },
      { id: 'a'.repeat(81), dueMs: 5, priority: 0 },
      { id: 'has space', dueMs: 5, priority: 0 },
      { id: 'é', dueMs: 5, priority: 0 },
      { id: 'a', dueMs: 1 }, // missing priority: must NOT modify existing 'a'
      null,
      [],
    ];
    for (const b of bad) expect(() => q.upsert(b)).toThrow('INVALID_INPUT');
    expect(() => q.popDue(-1, 1)).toThrow('INVALID_INPUT');
    expect(() => q.popDue(1, 1001)).toThrow('INVALID_INPUT');
    expect(() => q.popDue(1, 1.5)).toThrow('INVALID_INPUT');
    expect(() => q.cancel(42)).toThrow('INVALID_INPUT');
    expect(q.size()).toBe(1);
    expect(q.peek()).toEqual(e('a', 5, 1));
    q.assertInvariants();
  });

  it('accepts boundary values', () => {
    const q = filled([e('a'.repeat(80), Number.MAX_SAFE_INTEGER, 9), e('A:b_c-9', 0, 0)]);
    expect(q.popDue(Number.MAX_SAFE_INTEGER, 1000)).toHaveLength(2);
  });

  it('returned entries cannot mutate internal state; inputs are copied', () => {
    const input = { id: 'a', dueMs: 5, priority: 1 };
    const q = filled([input]);
    input.dueMs = 999; // caller mutates its own object afterwards
    const p = q.peek()! as { dueMs: number };
    expect(() => {
      p.dueMs = 0;
    }).toThrow(); // frozen
    expect(q.peek()).toEqual(e('a', 5, 1));
  });

  it('demonstrates what breaks if a moved node index is not updated (REPORT Q4)', () => {
    const q = filled([e('a', 1), e('b', 2), e('c', 3), e('d', 4)]);
    // Simulate a swap that forgot to update d's position in the index map.
    (q as unknown as { pos: Map<string, number> }).pos.set('d', 0);
    expect(() => q.assertInvariants()).toThrow(/I2/);
    // cancel('d') now removes whatever sits at slot 0 ('a'), silently dropping the wrong job
    q.cancel('d');
    expect(q.toSortedArray().map((x) => x.id)).not.toContain('a');
  });
});

/** Simple independent model: a plain array, sorted on every read. */
class ModelQueue {
  items = new Map<string, Entry>();
  upsert(x: Entry) {
    this.items.set(x.id, { ...x });
  }
  cancel(id: string) {
    return this.items.delete(id);
  }
  sorted() {
    return [...this.items.values()].sort(compareEntries);
  }
  peek() {
    return this.sorted()[0] ?? null;
  }
  popDue(now: number, limit: number) {
    const out = this.sorted().filter((x) => x.dueMs <= now).slice(0, limit);
    for (const x of out) this.items.delete(x.id);
    return out;
  }
}

describe('IndexedPriorityQueue: seeded random differential test', () => {
  for (const seed of [1, 20261204, 0xdeadbeef]) {
    it(`matches the model for 10,000 ops (seed ${seed})`, () => {
      const rnd = mulberry32(seed);
      const q = new IndexedPriorityQueue();
      const m = new ModelQueue();
      const ids = Array.from({ length: 200 }, (_, i) => `id-${i}`);
      const counts = { upsert: 0, cancel: 0, peek: 0, popDue: 0, size: 0, invalid: 0 };
      for (let step = 0; step < 10_000; step++) {
        const r = rnd();
        const id = ids[Math.floor(rnd() * ids.length)]!;
        if (r < 0.45) {
          const x = e(id, Math.floor(rnd() * 500), Math.floor(rnd() * 10));
          q.upsert(x);
          m.upsert(x);
          counts.upsert++;
        } else if (r < 0.65) {
          expect(q.cancel(id)).toBe(m.cancel(id));
          counts.cancel++;
        } else if (r < 0.8) {
          const now = Math.floor(rnd() * 500);
          const lim = Math.floor(rnd() * 5);
          expect(q.popDue(now, lim)).toEqual(m.popDue(now, lim));
          counts.popDue++;
        } else if (r < 0.9) {
          expect(q.peek()).toEqual(m.peek());
          counts.peek++;
        } else if (r < 0.97) {
          expect(q.size()).toBe(m.items.size);
          counts.size++;
        } else {
          expect(() => q.upsert({ id, dueMs: -Math.ceil(rnd() * 10), priority: 0 })).toThrow();
          counts.invalid++;
        }
        q.assertInvariants();
      }
      expect(q.toSortedArray()).toEqual(m.sorted());
      mkdirSync('../evidence/dsa', { recursive: true });
      writeFileSync(`../evidence/dsa/random-diff-seed-${seed}.json`, JSON.stringify({ seed, ops: 10_000, counts, finalSize: q.size() }, null, 2));
    });
  }
});
