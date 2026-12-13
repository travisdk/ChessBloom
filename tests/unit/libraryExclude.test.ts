import { describe, expect, it } from 'vitest';
import { Repos } from '../../src/data/repositories';
import { memoryDb } from './nodeDriver';

/** Two finished collections, each with one game that reached the same position. */
async function twoCollections() {
  const repos = new Repos(await memoryDb());
  const mine = await repos.library.startImport('mine', 1);
  await repos.library.addGames(mine, [{ white: 'Hansen', black: 'Olsen', result: '1-0', year: 2025, opening: 'Italian', pgn: '1. e4 e5 *', positions: ['start'] }]);
  await repos.library.finishImport(mine);
  const other = await repos.library.startImport('club', 2);
  await repos.library.addGames(other, [{ white: 'Berg', black: 'Hansen', result: '0-1', year: 2024, opening: 'Sicilian', pgn: '1. e4 c5 *', positions: ['start'] }]);
  await repos.library.finishImport(other);
  return { repos, mine, other };
}

describe('leaving collections out of the search', () => {
  it('searches every collection when none is left out', async () => {
    const { repos } = await twoCollections();
    expect(await repos.library.search({})).toHaveLength(2);
    expect(await repos.library.search({ player: 'Hansen', excludeImports: [] })).toHaveLength(2);
  });

  it('leaves the games of a left-out collection out of the name, opening and year search', async () => {
    const { repos, mine, other } = await twoCollections();
    const left = await repos.library.search({ player: 'Hansen', excludeImports: [mine] });
    expect(left.map((g) => g.importId)).toEqual([other]);
    expect(await repos.library.search({ excludeImports: [mine, other] })).toEqual([]);
    expect((await repos.library.search({ year: 2025, excludeImports: [mine] }))).toEqual([]);
  });

  it('leaves the same games out of the search by position', async () => {
    const { repos, mine, other } = await twoCollections();
    expect((await repos.library.gamesAtPosition('start')).map((g) => g.importId).sort()).toEqual([mine, other].sort());
    expect((await repos.library.gamesAtPosition('start', 50, [mine])).map((g) => g.importId)).toEqual([other]);
  });

  it('keeps the setting for the left-out collections, and the default is none', async () => {
    const repos = new Repos(await memoryDb());
    expect((await repos.settings.load()).excludedCollections).toEqual([]);
    await repos.settings.set('excludedCollections', [3, 5]);
    expect((await repos.settings.load()).excludedCollections).toEqual([3, 5]);
  });
});
