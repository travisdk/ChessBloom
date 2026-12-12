import { describe, expect, it } from 'vitest';
import { INDEXER_MAX_RATE_LIMIT_ROUNDS, INDEXER_MAX_STUDY_ATTEMPTS } from '../../src/core/config';
import { Indexer } from '../../src/core/indexer';
import { LichessApi } from '../../src/core/lichess';
import { CARO_STUDY_PGN } from '../fixtures/pgn';
import { realCatalog } from './helpers';
import { MemoryIndexStore, MockHttp, res } from './mocks';

const LIST = (updated: number) =>
  `{"id":"AAAAAAAA","name":"Mini Caro-Kann","createdAt":1,"updatedAt":${updated}}\n{"id":"ZZZZZZZZ","name":"Empty","createdAt":1,"updatedAt":5}\n`;

function setup(opts: { updated?: number; lastModified?: () => string; rateLimitOnce?: boolean } = {}) {
  const http = new MockHttp();
  let limited = !!opts.rateLimitOnce;
  const lm = opts.lastModified ?? (() => 'Mon, 01 Jan 2026 00:00:00 GMT');
  http.routes.push((method, url) => {
    if (url.includes('/api/study/by/')) return res(200, LIST(opts.updated ?? 10));
    if (url.includes('/api/study/AAAAAAAA.pgn')) {
      if (limited && method === 'GET') {
        limited = false;
        return res(429);
      }
      return method === 'HEAD' ? res(200, '', { 'last-modified': lm() }) : res(200, CARO_STUDY_PGN, { 'last-modified': lm() });
    }
    if (url.includes('/api/study/ZZZZZZZZ.pgn')) return res(200, '[Event "x"]\n\n*\n', { 'last-modified': lm() });
    return undefined;
  });
  const store = new MemoryIndexStore();
  const sleeps: number[] = [];
  let t = 1_000_000;
  const indexer = new Indexer(new LichessApi(http), store, realCatalog(), {
    sleep: async (ms) => void sleeps.push(ms),
    now: () => t,
    delayMs: 100,
    rateLimitWaitMs: 60_000,
  });
  return { http, store, indexer, sleeps, advance: (ms: number) => (t += ms) };
}

describe('background indexer', () => {
  it('lists studies, exports each once and matches chapters to the catalog', async () => {
    const { http, store, indexer } = setup();
    await indexer.runAuthor('testauthor');
    expect(http.count('GET', '/api/study/by/')).toBe(1);
    expect(http.count('GET', 'AAAAAAAA.pgn')).toBe(1);
    const chapters = store.chapters.get('AAAAAAAA')!;
    expect(chapters).toHaveLength(3);
    const adv = chapters.find((c) => c.name === 'Advance')!;
    expect(adv).toMatchObject({ matchVia: 'tags', orientation: 'black', chapterId: 'BBBBBBBB' });
    expect(adv.matchedOpeningId).toMatch(/^B12-/);
    expect(chapters.find((c) => c.name === 'Untagged')!.matchVia).toBe('moves');
    expect(store.studies.get('AAAAAAAA')).toMatchObject({ state: 'ready', chapterCount: 3, lastModified: 'Mon, 01 Jan 2026 00:00:00 GMT' });
    // study without playable chapters is still marked done
    expect(store.studies.get('ZZZZZZZZ')!.state).toBe('ready');
    expect(store.chapters.get('ZZZZZZZZ')).toEqual([]);
  });

  it('is polite: pauses before every request', async () => {
    const { indexer, sleeps, http } = setup();
    await indexer.runAuthor('testauthor');
    expect(sleeps.filter((s) => s === 100)).toHaveLength(http.calls.length);
  });

  it('does not touch the network again when nothing changed', async () => {
    const { http, indexer, advance } = setup();
    await indexer.runAuthor('testauthor');
    const before = http.calls.length;
    await indexer.runAuthor('testauthor'); // listed recently: no requests at all
    expect(http.calls.length).toBe(before);
    advance(13 * 3600_000);
    await indexer.runAuthor('testauthor'); // relist; studies unchanged, so no exports
    expect(http.count('GET', '.pgn')).toBe(2);
    expect(http.calls.length - before).toBe(1);
  });

  it('uses HEAD to skip unchanged studies and re-exports changed ones', async () => {
    let version = 'v1';
    const { http, store, indexer, advance } = setup({ lastModified: () => version });
    await indexer.runAuthor('testauthor');
    // Lichess reports the study as updated, but export is unchanged
    http.routes.unshift((_m, url) => (url.includes('/by/') ? res(200, LIST(99)) : undefined));
    advance(13 * 3600_000);
    const gets = http.count('GET', 'AAAAAAAA.pgn');
    await indexer.runAuthor('testauthor');
    expect(http.count('HEAD', 'AAAAAAAA.pgn')).toBe(1);
    expect(http.count('GET', 'AAAAAAAA.pgn')).toBe(gets);
    expect(store.studies.get('AAAAAAAA')!.state).toBe('ready');
    // now content changes
    version = 'v2';
    advance(13 * 3600_000);
    http.routes.unshift((_m, url) => (url.includes('/by/') ? res(200, LIST(100)) : undefined));
    await indexer.runAuthor('testauthor');
    expect(http.count('GET', 'AAAAAAAA.pgn')).toBe(gets + 1);
    expect(store.studies.get('AAAAAAAA')!.lastModified).toBe('v2');
  });

  it('waits out a 429 once and carries on', async () => {
    const { indexer, sleeps, store } = setup({ rateLimitOnce: true });
    await indexer.runAuthor('testauthor');
    expect(sleeps).toContain(60_000);
    expect(store.studies.get('AAAAAAAA')!.state).toBe('ready');
  });

  it('resumes where it left off after being stopped', async () => {
    const { http, store, indexer } = setup();
    const signal = { aborted: false };
    const stoppable = new Indexer(new LichessApi(http), store, realCatalog(), {
      sleep: async () => {},
      delayMs: 0,
      signal,
      onProgress: (p) => {
        if (p.done === 1) signal.aborted = true; // stop after the first study
      },
    });
    await stoppable.runAuthor('testauthor');
    const ready = [...store.studies.values()].filter((s) => s.state === 'ready').length;
    expect(ready).toBe(1);
    const listCalls = http.count('GET', '/api/study/by/');
    await indexer.runAuthor('testauthor');
    expect([...store.studies.values()].every((s) => s.state === 'ready')).toBe(true);
    expect(http.count('GET', '/api/study/by/')).toBe(listCalls); // did not re-list
  });

  it('marks a failing study as failed without stopping the author', async () => {
    const http = new MockHttp();
    http.routes.push((_m, url) => {
      if (url.includes('/by/')) return res(200, LIST(1));
      if (url.includes('AAAAAAAA')) return res(500);
      return res(200, '[Event "x"]\n\n*\n', { 'last-modified': 'x' });
    });
    const store = new MemoryIndexStore();
    const ix = new Indexer(new LichessApi(http), store, realCatalog(), { sleep: async () => {}, delayMs: 0 });
    await ix.runAuthor('a');
    expect(store.studies.get('AAAAAAAA')!.state).toBe('failed');
    expect(store.studies.get('ZZZZZZZZ')!.state).toBe('ready');
  });

  it('tries a failed study again on the next run, but gives up quietly after the cap', async () => {
    const http = new MockHttp();
    http.routes.push((_m, url) => {
      if (url.includes('/by/')) return res(200, '{"id":"AAAAAAAA","name":"Broken","createdAt":1,"updatedAt":1}\n');
      return res(500);
    });
    const store = new MemoryIndexStore();
    const ix = new Indexer(new LichessApi(http), store, realCatalog(), { sleep: async () => {}, delayMs: 0 });
    for (let run = 1; run <= INDEXER_MAX_STUDY_ATTEMPTS; run++) {
      await ix.runAll(['a']);
      expect(store.studies.get('AAAAAAAA')).toMatchObject({ state: 'failed', attempts: run }); // once per run, not in a loop
    }
    const exports = http.count('GET', 'AAAAAAAA.pgn');
    expect(exports).toBe(INDEXER_MAX_STUDY_ATTEMPTS);
    await ix.runAll(['a']);
    await ix.runAll(['a']);
    expect(http.count('GET', 'AAAAAAAA.pgn')).toBe(exports); // ignored from now on
  });

  it('a study that changed on Lichess gets a fresh start even after giving up', async () => {
    let updated = 1;
    let broken = true;
    const http = new MockHttp();
    http.routes.push((_m, url) => {
      if (url.includes('/by/')) return res(200, `{"id":"AAAAAAAA","name":"S","createdAt":1,"updatedAt":${updated}}\n`);
      return broken ? res(500) : res(200, CARO_STUDY_PGN, { 'last-modified': 'x' });
    });
    const store = new MemoryIndexStore();
    let t = 0;
    const ix = new Indexer(new LichessApi(http), store, realCatalog(), { sleep: async () => {}, delayMs: 0, now: () => t });
    for (let i = 0; i < INDEXER_MAX_STUDY_ATTEMPTS + 1; i++) await ix.runAll(['a']);
    expect(store.studies.get('AAAAAAAA')!.state).toBe('failed');
    broken = false;
    updated = 2;
    t += 13 * 3600_000;
    await ix.runAll(['a']);
    expect(store.studies.get('AAAAAAAA')).toMatchObject({ state: 'ready', attempts: 0 });
  });

  it('waits out a rate limit and carries on in the same session, across authors', async () => {
    const http = new MockHttp();
    let limits = 2; // two 429s in a row: more than the single wait inside one call
    http.routes.push((_m, url) => {
      if (url.includes('/by/a')) return res(200, '{"id":"AAAAAAAA","name":"One","createdAt":1,"updatedAt":1}\n');
      if (url.includes('/by/b')) return res(200, '{"id":"BBBBBBBB","name":"Two","createdAt":1,"updatedAt":1}\n');
      if (url.includes('AAAAAAAA.pgn') && limits-- > 0) return res(429);
      return res(200, '[Event "x"]\n\n*\n', { 'last-modified': 'x' });
    });
    const store = new MemoryIndexStore();
    const sleeps: number[] = [];
    let waits = 0;
    const ix = new Indexer(new LichessApi(http), store, realCatalog(), {
      sleep: async (ms) => void sleeps.push(ms),
      delayMs: 5,
      rateLimitWaitMs: 60_000,
      onWait: () => waits++,
    });
    await ix.runAll(['a', 'b']);
    expect([...store.studies.values()].map((s) => s.state)).toEqual(['ready', 'ready']);
    expect(sleeps.filter((s) => s === 60_000).length).toBe(2);
    expect(waits).toBe(1);
  });

  it('gives up for this session when Lichess keeps saying 429', async () => {
    const http = new MockHttp();
    http.routes.push(() => res(429));
    const store = new MemoryIndexStore();
    const ix = new Indexer(new LichessApi(http), store, realCatalog(), { sleep: async () => {}, delayMs: 0 });
    await ix.runAll(['a']);
    expect(store.studies.size).toBe(0);
    expect(http.calls.length).toBeLessThanOrEqual(INDEXER_MAX_RATE_LIMIT_ROUNDS * 2);
  });

  it('does the studies of the opening in focus first, whichever author wrote them', async () => {
    const http = new MockHttp();
    http.routes.push((_m, url) => {
      if (url.includes('/by/a')) return res(200, '{"id":"AAAAAAAA","name":"The French Defence","createdAt":1,"updatedAt":9}\n{"id":"CCCCCCCC","name":"Sicilian Najdorf","createdAt":1,"updatedAt":8}\n');
      if (url.includes('/by/b')) return res(200, '{"id":"BBBBBBBB","name":"Caro Kann: Advance Variation","createdAt":1,"updatedAt":1}\n');
      return res(200, '[Event "x"]\n\n*\n', { 'last-modified': 'x' });
    });
    const store = new MemoryIndexStore();
    const done: string[] = [];
    let focus: string[] | undefined = ['Caro-Kann Defense', 'Advance Variation'];
    const ix = new Indexer(new LichessApi(http), store, realCatalog(), {
      sleep: async () => {},
      delayMs: 0,
      focus: () => focus,
      onStudyDone: (s) => {
        done.push(s.id);
        focus = ['Sicilian Defense']; // the user navigates while indexing: priorities follow
      },
    });
    await ix.runAll(['a', 'b']);
    expect(done).toEqual(['BBBBBBBB', 'CCCCCCCC', 'AAAAAAAA']);
  });

  it('only indexes studies of the authors it was asked for', async () => {
    const http = new MockHttp();
    http.routes.push((_m, url) => (url.includes('/by/') ? res(200, '{"id":"AAAAAAAA","name":"x","createdAt":1,"updatedAt":1}\n') : res(200, '[Event "x"]\n\n*\n', { 'last-modified': 'x' })));
    const store = new MemoryIndexStore();
    await store.putStudy({ id: 'OLDOLDOL', author: 'unfollowed', title: 'x', updatedAt: 1, lastModified: null, state: 'pending', chapterCount: 0, attempts: 0 });
    const ix = new Indexer(new LichessApi(http), store, realCatalog(), { sleep: async () => {}, delayMs: 0 });
    await ix.runAll(['a']);
    expect(store.studies.get('OLDOLDOL')!.state).toBe('pending');
    expect(store.studies.get('AAAAAAAA')!.state).toBe('ready');
  });
});
