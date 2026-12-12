import { describe, expect, it } from 'vitest';
import { RelearnQueue } from '../../src/core/relearn';

describe('RelearnQueue: a missed question comes back later in the session', () => {
  it('comes back once three other questions are closed, not before', () => {
    const q = new RelearnQueue<string>(3, 3);
    expect(q.miss('a', 0, 'A')).toBe(true); // closed count 0 -> due at 4 (3 others + the missed one)
    expect(q.takeDue(0)).toBeUndefined();
    expect(q.takeDue(3)).toBeUndefined();
    expect(q.takeDue(4)).toBe('A');
    expect(q.size).toBe(0);
  });

  it('gives up on a key after the maximum number of misses, and queues nothing for the last one', () => {
    const q = new RelearnQueue<string>(3, 3);
    expect(q.miss('a', 0, 'A1')).toBe(true);
    expect(q.miss('a', 1, 'A2')).toBe(true);
    expect(q.miss('a', 2, 'A3')).toBe(false);
    expect(q.misses('a')).toBe(3);
    expect(q.size).toBe(2); // the first two only
    expect(q.takeAll()).toEqual(['A1', 'A2']);
  });

  it('counts misses per key: another question is not affected', () => {
    const q = new RelearnQueue<string>(3, 3);
    q.miss('a', 0, 'A');
    q.miss('a', 0, 'A');
    expect(q.miss('b', 0, 'B')).toBe(true);
    expect(q.misses('b')).toBe(1);
  });

  it('comes back in the order it was missed', () => {
    const q = new RelearnQueue<string>(1, 5);
    q.miss('a', 0, 'first');
    q.miss('b', 0, 'second');
    expect(q.takeDue(5)).toBe('first');
    expect(q.takeDue(5)).toBe('second');
  });

  it('at the end of a session, everything still queued is returned, so no miss is left unasked', () => {
    const q = new RelearnQueue<string>(3, 3);
    q.miss('a', 0, 'A');
    expect(q.takeAll()).toEqual(['A']);
    expect(q.takeAll()).toEqual([]);
  });
});
