import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { handleLine } from '../src/dsa/adapter.js';
import { IndexedPriorityQueue } from '../src/scheduler/IndexedPriorityQueue.js';

const fixture = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../fixtures/scheduler.json'), 'utf8')) as {
  input: unknown;
  expected: unknown;
}[];

describe('scheduler.json fixture through the JSON-lines adapter', () => {
  it('produces every expected result', () => {
    const q = new IndexedPriorityQueue();
    for (const step of fixture) {
      expect(handleLine(q, JSON.stringify(step.input))).toEqual(step.expected);
    }
  });

  it('malformed lines and unknown ops yield INVALID_INPUT without changing state', () => {
    const q = new IndexedPriorityQueue();
    handleLine(q, '{"op":"upsert","entry":{"id":"a","dueMs":1,"priority":0}}');
    for (const l of ['not json', '[]', '{"op":"nope"}', '{"op":"size","x":1}', '{"op":"popDue","nowMs":1}', '{"op":"cancel"}'])
      expect(handleLine(q, l)).toEqual({ error: 'INVALID_INPUT' });
    expect(handleLine(q, '{"op":"size"}')).toBe(1);
  });
});
