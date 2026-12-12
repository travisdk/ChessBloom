import { describe, expect, it } from 'vitest';
import { Cancelled, EXPLORER_CACHE_DAYS, ExplorerClient, cacheKey } from '../../src/core/explorer';
import { LichessError } from '../../src/core/lichess';
import type { ExplorerQuery } from '../../src/core/lichess';

const BODY = JSON.stringify({ white: 6, draws: 2, black: 2, moves: [{ san: 'e5', uci: 'e7e5', white: 6, draws: 2, black: 2 }] });
const q = (fen = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1'): ExplorerQuery => ({ source: 'lichess', fen, ratings: [1600], speeds: ['blitz'] });

function setup(behaviour: (n: number) => string | Error = () => BODY, extra: Partial<ConstructorParameters<typeof ExplorerClient>[2]> = {}) {
  const store = new Map<string, { body: string; fetchedAt: number }>();
  const sleeps: number[] = [];
  let calls = 0;
  let clock = 1_000_000;
  const fetcher = {
    async explorerRaw() {
      calls++;
      const r = behaviour(calls);
      if (r instanceof Error) throw r;
      return r;
    },
  };
  const client = new ExplorerClient(
    fetcher,
    { get: async (k) => store.get(k), put: async (k, body, now) => void store.set(k, { body, fetchedAt: now }) },
    { now: () => clock, sleep: async (ms) => void (sleeps.push(ms), (clock += ms)), ...extra },
  );
  return { client, store, sleeps, calls: () => calls, advance: (ms: number) => void (clock += ms) };
}

describe('explorer client', () => {
  it('asks Lichess once and answers repeats from the cache', async () => {
    const s = setup();
    const a = await s.client.query(q());
    const b = await s.client.query(q());
    expect(a.total).toBe(10);
    expect(b.moves[0]!.san).toBe('e5');
    expect(s.calls()).toBe(1);
    expect(s.client.stats).toMatchObject({ network: 1, cached: 1 });
  });

  it('treats positions that differ only in move counters as the same', async () => {
    const s = setup();
    await s.client.query(q('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1'));
    await s.client.query(q('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 5 9'));
    expect(s.calls()).toBe(1);
  });

  it('keeps masters, other ratings and other speeds apart', () => {
    const fen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
    const keys = new Set([
      cacheKey({ source: 'masters', fen }),
      cacheKey({ source: 'lichess', fen, ratings: [1600], speeds: ['blitz'] }),
      cacheKey({ source: 'lichess', fen, ratings: [1800], speeds: ['blitz'] }),
      cacheKey({ source: 'lichess', fen, ratings: [1600], speeds: ['rapid'] }),
    ]);
    expect(keys.size).toBe(4);
  });

  it('asks again when the cached answer is older than 30 days', async () => {
    const s = setup();
    await s.client.query(q());
    s.advance((EXPLORER_CACHE_DAYS - 1) * 86_400_000);
    await s.client.query(q());
    expect(s.calls()).toBe(1);
    s.advance(2 * 86_400_000);
    await s.client.query(q());
    expect(s.calls()).toBe(2);
  });

  it('pauses between requests to Lichess but not for cached answers', async () => {
    const s = setup(() => BODY, { delayMs: 500 });
    await s.client.query(q('8/8/8/8/8/8/8/K6k w - - 0 1'));
    await s.client.query(q('8/8/8/8/8/8/8/K5k1 w - - 0 1'));
    await s.client.query(q('8/8/8/8/8/8/8/K6k w - - 0 1')); // cached
    expect(s.sleeps).toEqual([500]);
  });

  it('waits a minute on "too many requests" and carries on', async () => {
    const waits: number[] = [];
    const s = setup((n) => (n <= 2 ? new LichessError('slow down', 429) : BODY), { onWait: (ms) => void waits.push(ms) });
    const r = await s.client.query(q());
    expect(r.total).toBe(10);
    expect(s.calls()).toBe(3);
    expect(s.sleeps.filter((x) => x === 60_000)).toHaveLength(2);
    expect(waits).toEqual([60_000, 0, 60_000, 0]);
    expect(s.client.stats.rateLimited).toBe(2);
  });

  it('gives up after many rate limits in a row, and passes login problems on', async () => {
    const limited = setup(() => new LichessError('slow down', 429));
    await expect(limited.client.query(q())).rejects.toMatchObject({ status: 429 });
    const noLogin = setup(() => new LichessError('login', 401));
    await expect(noLogin.client.query(q())).rejects.toMatchObject({ status: 401 });
    expect(noLogin.calls()).toBe(1);
  });

  it('stops when cancelled', async () => {
    const signal = { aborted: false };
    const s = setup(() => BODY, { signal });
    signal.aborted = true;
    await expect(s.client.query(q())).rejects.toBeInstanceOf(Cancelled);
    expect(s.calls()).toBe(0);
  });

  it('serves queries in the order they were asked, one at a time', async () => {
    const order: string[] = [];
    const s = setup((n) => (order.push(`call${n}`), BODY), { delayMs: 0 });
    await Promise.all([s.client.query(q('8/8/8/8/8/8/8/K6k w - - 0 1')), s.client.query(q('8/8/8/8/8/8/8/K5k1 w - - 0 1'))]);
    expect(order).toEqual(['call1', 'call2']);
  });
});
