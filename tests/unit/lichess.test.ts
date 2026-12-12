import { describe, expect, it } from 'vitest';
import { parseCuratedAuthors } from '../../src/core/authors';
import { LichessApi, LichessError, barScale, outcomeShares, parseExplorer, parseStudyList, parseStudyUrl, studySearchUrl } from '../../src/core/lichess';
import { MockHttp, res } from './mocks';

describe('Lichess URL parsing', () => {
  it('recognises study and chapter links in many shapes', () => {
    expect(parseStudyUrl('https://lichess.org/study/AbCdEfGh')).toEqual({ studyId: 'AbCdEfGh', chapterId: undefined });
    expect(parseStudyUrl('https://lichess.org/study/AbCdEfGh/12345678')).toEqual({ studyId: 'AbCdEfGh', chapterId: '12345678' });
    expect(parseStudyUrl('  lichess.org/study/AbCdEfGh/12345678?x=1#top ')).toEqual({ studyId: 'AbCdEfGh', chapterId: '12345678' });
    expect(parseStudyUrl('https://lichess.org/study/embed/AbCdEfGh/12345678')).toEqual({ studyId: 'AbCdEfGh', chapterId: '12345678' });
    expect(parseStudyUrl('https://lichess.org/study/AbCdEfGh.pgn')).toEqual({ studyId: 'AbCdEfGh', chapterId: undefined });
  });
  it('rejects everything else', () => {
    expect(parseStudyUrl('1. e4 e5')).toBeUndefined();
    expect(parseStudyUrl('https://example.com/study/AbCdEfGh')).toBeUndefined();
    expect(parseStudyUrl('https://lichess.org/@/someone')).toBeUndefined();
  });
  it('builds a study search link', () => {
    expect(studySearchUrl('Caro-Kann Defense: Advance Variation')).toBe(
      'https://lichess.org/study/search?q=Caro-Kann%20Defense%3A%20Advance%20Variation',
    );
  });
});

describe('Lichess API client (mocked)', () => {
  it('parses ndjson study lists and tolerates junk lines', () => {
    const l = parseStudyList('{"id":"aaaaaaaa","name":"One","createdAt":1,"updatedAt":2}\n\nnot json\n{"id":"bbbbbbbb","name":"Two"}\n');
    expect(l.map((s) => s.id)).toEqual(['aaaaaaaa', 'bbbbbbbb']);
    expect(l[0]!.updatedAt).toBe(2);
  });

  it('sends the token only when configured and surfaces auth errors', async () => {
    const http = new MockHttp();
    http.routes.push((_m, url) => (url.includes('explorer') ? res(401) : res(200, '{"moves":[]}')));
    const anon = new LichessApi(http);
    await expect(anon.explorer('x')).rejects.toBeInstanceOf(LichessError);
    expect(http.calls[0]!.headers.Authorization).toBeUndefined();
    const authed = new LichessApi(http, { token: () => 'lip_secret' });
    await expect(authed.explorer('x')).rejects.toMatchObject({ status: 401 });
    expect(http.calls[1]!.headers.Authorization).toBe('Bearer lip_secret');
  });

  it('asks again without the token when a signed-in call gets 403 on public data', async () => {
    const http = new MockHttp();
    http.routes.push((_m, _url, headers) => (headers.Authorization ? res(403) : res(200, 'PGN')));
    const authed = new LichessApi(http, { token: () => 'lip_secret' });
    const out = await authed.exportStudy('GZi874Eu');
    expect(out.pgn).toBe('PGN');
    expect(http.calls.map((c) => c.headers.Authorization)).toEqual(['Bearer lip_secret', undefined]);
  });

  it('parses explorer output', () => {
    const r = parseExplorer(
      JSON.stringify({ white: 10, draws: 5, black: 5, moves: [{ san: 'e4', uci: 'e2e4', white: 6, draws: 2, black: 2 }] }),
    );
    expect(r.total).toBe(20);
    expect(r.moves[0]).toMatchObject({ san: 'e4', total: 10 });
  });
});

describe('curated authors', () => {
  const valid = JSON.stringify({
    version: 1,
    authors: [
      { username: 'Alice', reason: 'Great Caro-Kann material', topics: ['Caro-Kann Defense'] },
      { username: 'alice', reason: 'duplicate' },
      { username: 'bad name!', reason: 'invalid' },
      { username: 'Bob_1' },
      42,
    ],
  });

  it('validates entries, drops duplicates and invalid names', () => {
    const l = parseCuratedAuthors(valid)!;
    expect(l.authors.map((a) => a.username)).toEqual(['Alice', 'Bob_1']);
    expect(l.authors[1]!.reason).toBe('');
    expect(parseCuratedAuthors('nope')).toBeUndefined();
    expect(parseCuratedAuthors('{"authors":"x"}')).toBeUndefined();
  });
});

describe('explorer bars', () => {
  it('splits a move into whole percentages that always add up to 100', () => {
    expect(outcomeShares({ white: 300, draws: 50, black: 150 })).toEqual([60, 10, 30]);
    expect(outcomeShares({ white: 1, draws: 1, black: 1 })).toEqual([34, 33, 33]);
    for (const [w, d, b] of [[7, 3, 1], [1, 0, 0], [999, 1, 1], [5, 5, 0]] as const) {
      const [x, y, z] = outcomeShares({ white: w, draws: d, black: b });
      expect(x + y + z).toBe(100);
    }
    expect(outcomeShares({ white: 0, draws: 0, black: 0 })).toEqual([0, 0, 0]);
  });
  it('makes the most played move fill the row and others proportionally shorter', () => {
    expect(barScale(500, 500)).toBe(100);
    expect(barScale(250, 500)).toBe(50);
    expect(barScale(1, 1000)).toBe(6); // still visible
    expect(barScale(0, 500)).toBe(0);
    expect(barScale(5, 0)).toBe(0);
  });
});
