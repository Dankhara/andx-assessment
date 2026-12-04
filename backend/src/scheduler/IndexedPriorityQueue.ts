/**
 * Indexed priority queue (array-backed binary min-heap + id -> heap-position map).
 *
 * Order: ascending (dueMs, priority, id) with ASCII lexical id comparison.
 *
 * Invariants (checked by assertInvariants() in tests):
 *   I1 heap order:  for every i > 0, cmp(heap[parent(i)], heap[i]) <= 0
 *   I2 index map:   pos.get(heap[i].id) === i for every i, and pos.size === heap.length
 * Every swap goes through place(), which writes both the slot and the map, so I2 cannot
 * drift. upsert/cancel locate a node in O(1) via the map, then sift at most the tree
 * height (floor(log2 n)) => O(log n). Memory is O(n): cancelled/replaced entries are
 * removed eagerly; there are no stale (lazily deleted) nodes.
 */

export interface Entry {
  readonly id: string;
  readonly dueMs: number;
  readonly priority: number;
}

export class InvalidInputError extends Error {
  readonly code = 'INVALID_INPUT';
  constructor(message = 'INVALID_INPUT') {
    super(message);
  }
}

const ID_RE = /^[A-Za-z0-9:_-]{1,80}$/;
const MAX_SAFE = Number.MAX_SAFE_INTEGER; // 9007199254740991

function isTimeMs(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= MAX_SAFE;
}

export function validateId(id: unknown): string {
  if (typeof id !== 'string' || !ID_RE.test(id)) throw new InvalidInputError();
  return id;
}

export function validateEntry(e: unknown): Entry {
  if (typeof e !== 'object' || e === null || Array.isArray(e)) throw new InvalidInputError();
  const o = e as Record<string, unknown>;
  const keys = Object.keys(o);
  if (keys.length !== 3 || !('id' in o) || !('dueMs' in o) || !('priority' in o)) throw new InvalidInputError();
  const id = validateId(o.id);
  if (!isTimeMs(o.dueMs)) throw new InvalidInputError();
  const p = o.priority;
  if (typeof p !== 'number' || !Number.isInteger(p) || p < 0 || p > 9) throw new InvalidInputError();
  return { id, dueMs: o.dueMs, priority: p };
}

/** ASCII lexical comparison; ids are restricted to ASCII so code-unit order == byte order. */
function cmpId(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compareEntries(a: Entry, b: Entry): number {
  if (a.dueMs !== b.dueMs) return a.dueMs < b.dueMs ? -1 : 1;
  if (a.priority !== b.priority) return a.priority < b.priority ? -1 : 1;
  return cmpId(a.id, b.id);
}

/** Internal mutable node; never handed to callers. */
interface Node {
  id: string;
  dueMs: number;
  priority: number;
}

const copy = (n: Node): Entry => Object.freeze({ id: n.id, dueMs: n.dueMs, priority: n.priority });

export class IndexedPriorityQueue {
  private heap: Node[] = [];
  private pos = new Map<string, number>();

  size(): number {
    return this.heap.length;
  }

  peek(): Entry | null {
    return this.heap.length === 0 ? null : copy(this.heap[0]!);
  }

  has(id: string): boolean {
    return this.pos.has(id);
  }

  get(id: string): Entry | null {
    const i = this.pos.get(id);
    return i === undefined ? null : copy(this.heap[i]!);
  }

  /** Insert, or fully replace the scheduling fields of an existing id (earlier or later). O(log n). */
  upsert(input: unknown): null {
    const e = validateEntry(input); // throws before any mutation
    const i = this.pos.get(e.id);
    if (i === undefined) {
      const node: Node = { id: e.id, dueMs: e.dueMs, priority: e.priority };
      this.heap.push(node);
      this.pos.set(node.id, this.heap.length - 1);
      this.siftUp(this.heap.length - 1);
    } else {
      const node = this.heap[i]!;
      node.dueMs = e.dueMs;
      node.priority = e.priority;
      // Key may have moved either direction; at most one of these moves the node.
      this.siftUp(i);
      this.siftDown(this.pos.get(e.id)!);
    }
    return null;
  }

  /** Remove if present. O(log n). */
  cancel(idInput: unknown): boolean {
    const id = validateId(idInput);
    const i = this.pos.get(id);
    if (i === undefined) return false;
    this.removeAt(i);
    return true;
  }

  /** Remove and return up to `limit` entries with dueMs <= nowMs, in order. O(k log n); O(1) if none due. */
  popDue(nowMsInput: unknown, limitInput: unknown): Entry[] {
    if (!isTimeMs(nowMsInput)) throw new InvalidInputError();
    const limit = limitInput;
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 0 || limit > 1000) {
      throw new InvalidInputError();
    }
    const out: Entry[] = [];
    while (out.length < limit && this.heap.length > 0 && this.heap[0]!.dueMs <= nowMsInput) {
      out.push(copy(this.heap[0]!));
      this.removeAt(0);
    }
    return out;
  }

  /** Snapshot in sorted order (O(n log n)); for diagnostics/tests only. */
  toSortedArray(): Entry[] {
    return this.heap.map(copy).sort(compareEntries);
  }

  private removeAt(i: number): void {
    const last = this.heap.length - 1;
    const removed = this.heap[i]!;
    if (i !== last) {
      const moved = this.heap[last]!;
      this.place(moved, i);
      this.heap.pop();
      this.pos.delete(removed.id);
      // The moved node may belong above OR below slot i.
      this.siftUp(i);
      this.siftDown(this.pos.get(moved.id)!);
    } else {
      this.heap.pop();
      this.pos.delete(removed.id);
    }
  }

  /** The ONLY way a node is written into a slot: keeps I2 (index map) in step with the array. */
  private place(node: Node, i: number): void {
    this.heap[i] = node;
    this.pos.set(node.id, i);
  }

  private siftUp(i: number): void {
    const node = this.heap[i]!;
    while (i > 0) {
      const p = (i - 1) >> 1;
      const parent = this.heap[p]!;
      if (compareEntries(parent, node) <= 0) break;
      this.place(parent, i);
      i = p;
    }
    this.place(node, i);
  }

  private siftDown(i: number): void {
    const n = this.heap.length;
    const node = this.heap[i]!;
    for (;;) {
      const l = 2 * i + 1;
      if (l >= n) break;
      const r = l + 1;
      const c = r < n && compareEntries(this.heap[r]!, this.heap[l]!) < 0 ? r : l;
      if (compareEntries(this.heap[c]!, node) >= 0) break;
      this.place(this.heap[c]!, i);
      i = c;
    }
    this.place(node, i);
  }

  /** Throws if I1 or I2 is violated. O(n); tests only. */
  assertInvariants(): void {
    if (this.pos.size !== this.heap.length) throw new Error(`I2: map size ${this.pos.size} != heap ${this.heap.length}`);
    for (let i = 0; i < this.heap.length; i++) {
      const node = this.heap[i]!;
      if (this.pos.get(node.id) !== i) throw new Error(`I2: pos[${node.id}]=${this.pos.get(node.id)} expected ${i}`);
      if (i > 0 && compareEntries(this.heap[(i - 1) >> 1]!, node) > 0) throw new Error(`I1: heap order at ${i}`);
    }
  }
}
