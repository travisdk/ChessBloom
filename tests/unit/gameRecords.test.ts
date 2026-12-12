import { describe, expect, it } from 'vitest';
import { NO_FILTER, filterGames, levelsIn, parseUcis, pgnFileName, sortGames, userOutcome } from '../../src/core/gameRecord';
import type { GameListFields } from '../../src/core/gameRecord';

const game = (over: Partial<GameListFields> & { id: number }): GameListFields & { playedAt: number } => ({
  playedAt: 1_000,
  level: 800,
  color: 'white',
  result: '1-0',
  status: 'finished',
  gameType: 'free',
  opening: '',
  ...over,
});

describe('userOutcome', () => {
  it('reads the result from the side of the user', () => {
    expect(userOutcome('white', '1-0')).toBe('win');
    expect(userOutcome('white', '0-1')).toBe('loss');
    expect(userOutcome('black', '0-1')).toBe('win');
    expect(userOutcome('black', '1-0')).toBe('loss');
    expect(userOutcome('black', '1/2-1/2')).toBe('draw');
    expect(userOutcome('black', '*')).toBeUndefined();
  });
});

describe('filterGames', () => {
  const rows = [
    game({ id: 1, color: 'white', result: '1-0', opening: 'Sicilian Defense' }),
    game({ id: 2, color: 'black', result: '1-0', level: 1200, status: 'ongoing' }),
    game({ id: 3, color: 'black', result: '1/2-1/2', opening: 'Caro-Kann Defense', gameType: 'opening' }),
    game({ id: 4, color: 'white', result: '*', status: 'ongoing', opening: 'Italian Game' }),
  ];
  it('keeps everything with no filter', () => {
    expect(filterGames(rows, NO_FILTER)).toHaveLength(4);
  });
  it('filters by outcome, colour, level, status and game type', () => {
    expect(filterGames(rows, { ...NO_FILTER, outcome: 'loss' }).map((g) => g.id)).toEqual([2]);
    expect(filterGames(rows, { ...NO_FILTER, outcome: 'draw' }).map((g) => g.id)).toEqual([3]);
    expect(filterGames(rows, { ...NO_FILTER, color: 'black' }).map((g) => g.id)).toEqual([2, 3]);
    expect(filterGames(rows, { ...NO_FILTER, level: 1200 }).map((g) => g.id)).toEqual([2]);
    expect(filterGames(rows, { ...NO_FILTER, status: 'ongoing' }).map((g) => g.id)).toEqual([2, 4]);
    expect(filterGames(rows, { ...NO_FILTER, gameType: 'opening' }).map((g) => g.id)).toEqual([3]);
  });
  it('matches the opening text without case or accents', () => {
    expect(filterGames(rows, { ...NO_FILTER, text: 'sicilian' }).map((g) => g.id)).toEqual([1]);
    expect(filterGames(rows, { ...NO_FILTER, text: '  CARO ' }).map((g) => g.id)).toEqual([3]);
    expect(filterGames(rows, { ...NO_FILTER, text: 'queen' })).toEqual([]);
  });
});

describe('sortGames, levels, file names and UCI lists', () => {
  const rows = [game({ id: 1, playedAt: 5 }), game({ id: 2, playedAt: 9 }), game({ id: 3, playedAt: 5 })];
  it('sorts by date, newest first by default, and keeps ties in a stable order', () => {
    expect(sortGames(rows).map((g) => g.id)).toEqual([2, 3, 1]);
    expect(sortGames(rows, 'oldest').map((g) => g.id)).toEqual([1, 3, 2]);
    expect(rows.map((g) => g.id)).toEqual([1, 2, 3]); // the input is not changed
  });
  it('lists the levels that occur, lowest first', () => {
    expect(levelsIn([game({ id: 1, level: 1200 }), game({ id: 2, level: 400 }), game({ id: 3, level: 1200 })])).toEqual([400, 1200]);
  });
  it('makes a file name from the start date and the id', () => {
    const d = new Date(2026, 2, 4, 12).getTime();
    expect(pgnFileName({ playedAt: d, id: 7 })).toBe('chessbloom-2026-03-04-7.pgn');
  });
  it('reads stored UCI lists and treats anything else as no moves', () => {
    expect(parseUcis('["e2e4","e7e5"]')).toEqual(['e2e4', 'e7e5']);
    expect(parseUcis('not json')).toEqual([]);
    expect(parseUcis('{"a":1}')).toEqual([]);
    expect(parseUcis('[1,2]')).toEqual([]);
  });
});
