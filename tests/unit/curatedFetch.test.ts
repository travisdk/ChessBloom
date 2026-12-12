import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CURATED_AUTHORS_URL } from '../../src/core/config';
import { checkCuratedAuthors, parseCuratedAuthors, storedCuratedList, CURATED_RAW_KEY } from '../../src/core/authors';
import type { CuratedList } from '../../src/core/authors';
import { MockHttp, res } from './mocks';

const bundledRaw = readFileSync(new URL('../../src/data/curated-authors.json', import.meta.url), 'utf8');
const bundled = parseCuratedAuthors(bundledRaw)!;
const URL_ = 'https://example.test/curated-authors.json';
const remote = JSON.stringify({ version: 4, updated: '2027-01-01', authors: [{ username: 'Alice', reason: 'Caro-Kann lines' }, { username: 'Bob_1', reason: 'French' }] });

function httpWith(...routes: Parameters<MockHttp['routes']['push']>) {
  const http = new MockHttp();
  http.routes.push(...routes);
  return http;
}
const offline = { request: async () => Promise.reject(new Error('offline')) };

describe('checking for an updated author list (on request only)', () => {
  it('a valid list is updated, with its number of authors', async () => {
    const r = await checkCuratedAuthors(httpWith(() => res(200, remote)), URL_, bundled);
    expect(r.kind).toBe('updated');
    if (r.kind === 'updated') {
      expect(r.list.authors.map((a) => a.username)).toEqual(['Alice', 'Bob_1']);
      expect(r.raw).toBe(remote);
    }
  });

  it('the same list as the one in use says so, and is not an update', async () => {
    const current = parseCuratedAuthors(remote) as CuratedList;
    expect((await checkCuratedAuthors(httpWith(() => res(200, remote)), URL_, current)).kind).toBe('same');
  });

  it('a repository or tag that does not exist yet (404) fails quietly', async () => {
    expect((await checkCuratedAuthors(httpWith(() => res(404)), URL_, bundled)).kind).toBe('failed');
  });

  it('being offline fails quietly', async () => {
    expect((await checkCuratedAuthors(offline, URL_, bundled)).kind).toBe('failed');
  });

  it('an unreadable file fails and changes nothing', async () => {
    expect((await checkCuratedAuthors(httpWith(() => res(200, '<html>not json</html>')), URL_, bundled)).kind).toBe('failed');
    expect((await checkCuratedAuthors(httpWith(() => res(200, '{"authors":"x"}')), URL_, bundled)).kind).toBe('failed');
  });

  it('a list with no authors fails: an empty file never replaces the list in use', async () => {
    expect((await checkCuratedAuthors(httpWith(() => res(200, '{"authors":[]}')), URL_, bundled)).kind).toBe('failed');
  });

  it('a server error fails quietly', async () => {
    expect((await checkCuratedAuthors(httpWith(() => res(500, remote)), URL_, bundled)).kind).toBe('failed');
  });
});

describe('the list the app uses: a fetched copy when it is valid, otherwise the bundled one', () => {
  const store = (raw: unknown) => ({ getRaw: async (key: string) => (key === CURATED_RAW_KEY ? raw : undefined) });

  it('the bundled copy is used until a list has been fetched', async () => {
    expect(await storedCuratedList(store(undefined), bundled)).toBe(bundled);
  });

  it('a fetched copy that is valid is used', async () => {
    expect((await storedCuratedList(store(remote), bundled)).authors).toHaveLength(2);
  });

  it('a stored copy that is broken or empty is ignored: the bundled copy stays', async () => {
    expect(await storedCuratedList(store('not json'), bundled)).toBe(bundled);
    expect(await storedCuratedList(store('{"authors":[]}'), bundled)).toBe(bundled);
    expect(await storedCuratedList(store(42), bundled)).toBe(bundled);
  });

  it('the bundled copy parses and is not empty', () => {
    expect(bundled.authors.length).toBeGreaterThan(0);
  });
});

describe('where the list comes from', () => {
  it('the URL points at the authors-v3 tag, at the file in the repository', () => {
    expect(CURATED_AUTHORS_URL).toBe('https://raw.githubusercontent.com/travisdk/ChessBloom/authors-v3/src/data/curated-authors.json');
  });

  it('nothing fetches the list on start: only the settings screen refers to it', () => {
    const app = readFileSync(new URL('../../src/App.tsx', import.meta.url), 'utf8');
    const settings = readFileSync(new URL('../../src/ui/Settings.tsx', import.meta.url), 'utf8');
    expect(app).not.toMatch(/CURATED_AUTHORS_URL|checkCuratedAuthors/);
    expect(settings).toContain('checkCuratedAuthors');
  });
});
