import { describe, expect, it } from 'vitest';
import { COLLECTION_GAME_LIMIT, countGamesUpTo, isCollection, looksLikeCollection, parseGamesTab, tabToOpen } from '../../src/core/importChoice';

const games = (n: number) => Array.from({ length: n }, (_, i) => `[Event "E${i}"]\n[White "A"]\n[Black "B"]\n\n1. e4 e5 *\n`).join('\n');

describe('does a PGN look like a collection of games?', () => {
  it('the limit is 50 games: at the limit it is still lines, one more is a collection', () => {
    expect(COLLECTION_GAME_LIMIT).toBe(50);
    expect(looksLikeCollection(0)).toBe(false);
    expect(looksLikeCollection(1)).toBe(false);
    expect(looksLikeCollection(49)).toBe(false);
    expect(looksLikeCollection(50)).toBe(false);
    expect(looksLikeCollection(51)).toBe(true);
    expect(looksLikeCollection(5000)).toBe(true);
  });

  it('counts the games of a text: under, on and over the limit, and an empty text', async () => {
    expect(await isCollection(games(3))).toBe(false);
    expect(await isCollection(games(50))).toBe(false);
    expect(await isCollection(games(51))).toBe(true);
    expect(await isCollection('')).toBe(false);
    expect(await isCollection('just some text')).toBe(false);
    expect(await countGamesUpTo(games(7))).toBe(7);
  });

  it('stops reading as soon as the limit is passed (a huge file is not read to the end)', async () => {
    let parts = 0;
    async function* stream() {
      for (let i = 0; i < 100_000; i++) {
        parts++;
        yield games(1) + '\n';
      }
    }
    expect(await isCollection(stream())).toBe(true);
    expect(parts).toBeLessThan(100);
  });

  it('works on a text that comes in small parts', async () => {
    const text = games(51);
    async function* parts() {
      for (let i = 0; i < text.length; i += 13) yield text.slice(i, i + 13);
    }
    expect(await isCollection(parts())).toBe(true);
    expect(await isCollection((async function* () { yield games(50); })())).toBe(false);
  });
});

describe('the tab of the Games screen', () => {
  it('knows the three tabs, and an unknown or missing value gives "mine"', () => {
    expect(parseGamesTab('collection')).toBe('collection');
    expect(parseGamesTab('starred')).toBe('starred');
    expect(parseGamesTab('mine')).toBe('mine');
    expect(parseGamesTab(undefined)).toBe('mine');
    expect(parseGamesTab('nonsense')).toBe('mine');
    expect(parseGamesTab(3)).toBe('mine');
  });
  it('a tab that is asked for wins; otherwise the last chosen one is used', () => {
    expect(tabToOpen('collection', 'starred')).toBe('collection');
    expect(tabToOpen(undefined, 'starred')).toBe('starred');
    expect(tabToOpen(undefined, undefined)).toBe('mine');
  });
});
