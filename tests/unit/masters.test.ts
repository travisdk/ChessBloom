import { describe, expect, it } from 'vitest';
import { LIBRARY_INDEX_PLY, loadMasterPgn, mastersNeedLogin, mastersQuery, playerLine, resultOf, splitPgnGames, startNodeFor, summarizeGame } from '../../src/core/masters';
import { parseViewGame } from '../../src/core/gameViewer';
import { parseExplorer } from '../../src/core/lichess';
import { MASTERS_E4_JSON, MASTER_GAME_PGN, OWN_PGN_FILE } from '../fixtures/masters';

describe('masters explorer answer', () => {
  it('lists the master games that reached the position, with players, ratings, year and winner', () => {
    const r = parseExplorer(MASTERS_E4_JSON);
    expect(r.topGames.map((g) => g.id)).toEqual(['zEaZZlau', 'bjSF8DMw', 'fdEBFvQj']);
    expect(r.topGames[0]).toMatchObject({ white: 'Nakamura, Hi', whiteRating: 2816, black: 'Carlsen, M.', blackRating: 2839, winner: 'black', year: 2025 });
    expect(r.topGames[1]!.winner).toBeNull();
    expect(r.moves[0]!.san).toBe('c5');
  });

  it('an answer without master games gives an empty list, not an error', () => {
    expect(parseExplorer('{"white":0,"draws":0,"black":0,"moves":[]}').topGames).toEqual([]);
  });

  it('asks for at most fifteen games and no move list', () => {
    const q = mastersQuery('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1');
    expect(q).toMatchObject({ source: 'masters', moves: 0, topGames: 15 });
  });

  it('the result text follows the winner', () => {
    expect(resultOf({ winner: 'white' })).toBe('1-0');
    expect(resultOf({ winner: 'black' })).toBe('0-1');
    expect(resultOf({ winner: null })).toBe('½-½');
  });

  it('a player line shows names and ratings, and a dash where the rating is unknown', () => {
    expect(playerLine({ white: 'A, B', whiteRating: 2500, black: 'C, D', winner: null, id: 'x' })).toBe('A, B (2500) – C, D (–)');
  });
});

describe('the start of a master game', () => {
  const game = parseViewGame(MASTER_GAME_PGN)!;

  it('starts at the node that has the position it was opened at', () => {
    const afterE4 = game.nodes[1]!.fen;
    expect(startNodeFor(game, afterE4)).toBe(1);
  });

  it('ignores the move counters when matching', () => {
    const afterE4 = game.nodes[1]!.fen.split(' ').slice(0, 4).join(' ') + ' 0 9';
    expect(startNodeFor(game, afterE4)).toBe(1);
  });

  it('starts at the beginning when the position is not in the game', () => {
    expect(startNodeFor(game, 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1')).toBe(0);
  });
});

describe('reading a PGN file', () => {
  it('splits a file with several games into one text per game', () => {
    const games = splitPgnGames(OWN_PGN_FILE);
    expect(games).toHaveLength(2);
    expect(games[0]!.startsWith('[Event "Club"]')).toBe(true);
    expect(games[1]).toContain('Petersen, Carl');
  });

  it('a file with no games gives no games', () => {
    expect(splitPgnGames('   \n\n')).toEqual([]);
  });

  it('summarises headers and indexes the positions of the first moves', () => {
    const s = summarizeGame(MASTER_GAME_PGN)!;
    expect(s).toMatchObject({ white: 'Nakamura, Hi', black: 'Carlsen, M.', whiteRating: 2816, blackRating: 2839, year: 2025, result: '0-1', opening: 'Pirc Defense' });
    expect(s.positions.length).toBeGreaterThan(5);
    expect(new Set(s.positions).size).toBe(s.positions.length);
  });

  it('indexes at most the first forty half-moves', () => {
    // 30 full moves of knights going out and back: legal, and 60 half-moves long
    const moves = Array.from({ length: 30 }, (_, k) => `${k + 1}. ${k % 2 === 0 ? 'Nf3 Nf6' : 'Ng1 Ng8'}`).join(' ');
    const many = `[Event "Long"]\n[White "A"]\n[Black "B"]\n\n${moves} *`;
    const s = summarizeGame(many);
    expect(s).toBeDefined();
    expect(LIBRARY_INDEX_PLY).toBe(40);
    expect(s).toBeDefined();
    expect(s!.positions.length).toBeLessThanOrEqual(LIBRARY_INDEX_PLY + 1);
  });

  it('a game that cannot be read gives nothing', () => {
    expect(summarizeGame('[Event "Broken"]\n\n1. Qz9 *')).toBeUndefined();
  });
});

describe('who gets master games, and where a game is read from', () => {
  it('only a signed-in user asks for master games', () => {
    expect(mastersNeedLogin('in')).toBe(false);
    expect(mastersNeedLogin('out')).toBe(true);
    expect(mastersNeedLogin('signing-in')).toBe(true);
  });

  it('a saved game is read from storage, with no request to Lichess', async () => {
    let asked = 0;
    const saved = { get: async (id: string) => (id === 'zEaZZlau' ? { pgn: MASTER_GAME_PGN } : undefined) };
    const fetch = { gamePgn: async () => (asked++, MASTER_GAME_PGN) };
    const r = await loadMasterPgn(saved, fetch, 'zEaZZlau');
    expect(r).toEqual({ pgn: MASTER_GAME_PGN, starred: true });
    expect(asked).toBe(0);
  });

  it('an unsaved game is fetched once', async () => {
    let asked = 0;
    const saved = { get: async () => undefined };
    const fetch = { gamePgn: async () => (asked++, MASTER_GAME_PGN) };
    expect(await loadMasterPgn(saved, fetch, 'bjSF8DMw')).toEqual({ pgn: MASTER_GAME_PGN, starred: false });
    expect(asked).toBe(1);
  });
});
