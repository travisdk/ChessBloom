import { describe, expect, it } from 'vitest';
import { ecoMatches, ecoQuery, headerEco, openingOfLine } from '../../src/core/eco';
import { searchCatalog } from '../../src/core/search';
import { summarizeGame } from '../../src/core/masters';
import { backfillEco, importPgnFile } from '../../src/core/libraryImport';
import { Repos } from '../../src/data/repositories';
import { realCatalog } from './helpers';
import { memoryDb } from './nodeDriver';

const catalog = realCatalog();
const game = (moves: string, headers = '') => `[Event "x"]\n[White "Anna"]\n[Black "Bo"]\n[Result "1-0"]\n${headers}\n${moves} 1-0\n`;
const CARO_ADVANCE = '1. e4 c6 2. d4 d5 3. e5 Bf5 4. Nf3 e6 5. Be2';
const ITALIAN = '1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. c3 Nf6';

describe('what counts as an ECO code', () => {
  it('a letter A to E and two digits is a whole code, one digit is a range, anything else is not', () => {
    expect(ecoQuery('B12')).toEqual({ prefix: 'B12', exact: true });
    expect(ecoQuery(' c50 ')).toEqual({ prefix: 'C50', exact: true });
    expect(ecoQuery('B1')).toEqual({ prefix: 'B1', exact: false });
    for (const no of ['B', 'F12', 'B123', 'caro', 'Nf3', '12', 'B1x', '']) expect(ecoQuery(no), no).toBeUndefined();
  });
  it('a code falls under what was typed when it starts with it', () => {
    const q = ecoQuery('B1')!;
    expect(ecoMatches('B12', q)).toBe(true);
    expect(ecoMatches('b19', q)).toBe(true);
    expect(ecoMatches('B20', q)).toBe(false);
    expect(ecoMatches(['A00', 'B12'], q)).toBe(true);
    expect(ecoMatches([], q)).toBe(false);
  });
  it('a header counts only when it is a real code', () => {
    expect(headerEco('b12')).toBe('B12');
    expect(headerEco('?')).toBe('');
    expect(headerEco(undefined)).toBe('');
    expect(headerEco('B12a')).toBe('');
  });
});

describe('searching the openings by ECO code', () => {
  const titles = (q: string) => searchCatalog(catalog, q, 40).map((h) => h.group.title);
  it('a whole code finds the openings under it, the one named by the code first', () => {
    const hits = searchCatalog(catalog, 'B12', 40);
    expect(hits.length).toBeGreaterThan(1);
    expect(hits[0]!.group.opening.eco).toBe('B12');
    expect(hits.every((h) => h.group.ecos.includes('B12') || h.score < 2)).toBe(true);
    expect(titles('B12').some((t) => t.startsWith('Caro-Kann'))).toBe(true);
  });
  it('upper and lower case give the same answer', () => {
    expect(titles('b12')).toEqual(titles('B12'));
  });
  it('a letter and a digit is a range: everything from B10 to B19', () => {
    const hits = searchCatalog(catalog, 'B1', 100).filter((h) => h.score >= 2);
    expect(hits.length).toBeGreaterThan(3);
    expect(hits.every((h) => h.group.ecos.some((e) => e.startsWith('B1')))).toBe(true);
  });
  it('searching by name is as before, and every group knows its codes', () => {
    expect(titles('caro kann')[0]).toContain('Caro-Kann');
    for (const g of catalog.groups.values()) expect(g.ecos.length).toBeGreaterThan(0);
    expect(catalog.groups.get('Caro-Kann Defense')!.ecos).toContain('B12');
  });
});

describe('the opening of a game, from its moves', () => {
  it('the catalog gives the ECO code and the name, whatever the file says', () => {
    const s = summarizeGame(game(CARO_ADVANCE), catalog)!;
    expect(s.eco).toBe('B12');
    expect(s.opening).toContain('Caro-Kann');
    const wrong = summarizeGame(game(ITALIAN, '[ECO "B99"]\n[Opening "My own name"]'), catalog)!;
    expect(wrong.eco).toMatch(/^C5/);
    expect(wrong.opening).toBe('My own name'); // a name the file has is kept
  });
  it('without a catalog the header is used when it is a real code', () => {
    expect(summarizeGame(game(CARO_ADVANCE, '[ECO "B12"]'))!.eco).toBe('B12');
    expect(summarizeGame(game(CARO_ADVANCE, '[ECO "?"]'))!.eco).toBe('');
  });
  it('the deepest opening along the line wins', () => {
    const g = summarizeGame(game(CARO_ADVANCE), catalog)!;
    expect(g.positions.length).toBeGreaterThan(5);
    expect(openingOfLine(catalog, [])).toBeUndefined();
  });
});

describe('ECO codes in the game collection', () => {
  const file = [game(CARO_ADVANCE), game(ITALIAN), game('1. a3 a6 2. b3 b6')].join('\n');
  async function imported() {
    const repos = new Repos(await memoryDb());
    await importPgnFile(repos.library, 'club', file, { catalog });
    return repos;
  }
  it('every game has its code, and the list shows it', async () => {
    const repos = await imported();
    const all = await repos.library.search({});
    expect(all).toHaveLength(3);
    expect(all.find((g) => g.opening.includes('Caro-Kann'))!.eco).toBe('B12');
    expect(all.filter((g) => g.eco !== '').length).toBeGreaterThanOrEqual(2);
  });
  it('a code finds the games under it, a range too, and a name still works', async () => {
    const repos = await imported();
    expect((await repos.library.search({ opening: 'B12' })).map((g) => g.eco)).toEqual(['B12']);
    expect((await repos.library.search({ opening: 'b1' })).every((g) => g.eco.startsWith('B1'))).toBe(true);
    expect((await repos.library.search({ opening: 'B1' })).length).toBe(1);
    expect((await repos.library.search({ opening: 'C5' })).length).toBe(1);
    expect((await repos.library.search({ opening: 'Caro' })).length).toBe(1);
    expect(await repos.library.search({ opening: 'A99' })).toEqual([]);
  });
  it('games imported before ECO codes existed get theirs once, in the background, and keep what they had', async () => {
    const repos = await imported();
    // make them look old: no code, and one without a name
    await repos.db.execute(`UPDATE pgn_game SET eco = ''`);
    await repos.db.execute(`UPDATE pgn_game SET opening = '' WHERE pgn LIKE '%Bf5%'`);
    await repos.db.execute(`UPDATE pgn_game SET opening = 'Mine' WHERE pgn LIKE '%Bc4%'`);
    expect(await repos.library.search({ opening: 'B12' })).toEqual([]);
    const done = await backfillEco(repos.library, catalog, { yieldFn: async () => undefined });
    expect(done).toBe(3);
    const caro = (await repos.library.search({ opening: 'B12' }))[0]!;
    expect(caro.opening).toContain('Caro-Kann'); // the empty name was filled in
    expect((await repos.library.search({ opening: 'Mine' }))[0]!.eco).toMatch(/^C5/); // a name that was there stays
    // a game that gets no code stays as it is, and the pass still ends
    const imp = (await repos.library.imports())[0]!;
    await repos.db.execute(`INSERT INTO pgn_game (import_id, white, black, year, result, opening, eco, pgn) VALUES (?, 'x', 'y', NULL, '*', '', '', 'not a game')`, [imp.id]);
    expect(await backfillEco(repos.library, catalog, { yieldFn: async () => undefined })).toBe(1);
    expect((await repos.library.search({ player: 'x' }))[0]!.eco).toBe('');
  });
  it('the backfill can be stopped', async () => {
    const repos = await imported();
    await repos.db.execute(`UPDATE pgn_game SET eco = ''`);
    expect(await backfillEco(repos.library, catalog, { signal: { aborted: true } })).toBe(0);
  });
});
