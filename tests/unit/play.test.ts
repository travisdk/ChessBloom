import { describe, expect, it } from 'vitest';
import { UciEngine } from '../../src/core/engine';
import type { EngineLine } from '../../src/core/engine';
import { describeEval, scoreNumber } from '../../src/core/evalText';
import { LEVELS, levelParams, pickMove, ratingGroupsFor, searchOptions, thinkDelay } from '../../src/core/strength';
import { acceptsDraw, DRAW_MAX_CP, DRAW_MIN_PLY, HUMAN_MIN_POSITION_GAMES, humanOpeningMove } from '../../src/core/opponent';
import { afterMoveMs, agreeDraw, CLOCKS, currentFen, detectEnd, formatClock, gamePgn, newGame, playMove, resign, sideToMove, takeBack, timeout } from '../../src/core/game';
import type { GameState } from '../../src/core/game';
import { BLUNDER_CP, classifyLoss, INACCURACY_CP, MISTAKE_CP, moveLoss, reviewGame } from '../../src/core/gameReview';
import { bookMove, openingCheck, randomLine } from '../../src/core/openingCheck';
import { mergeLine } from '../../src/core/mergeLine';
import { treeFromPgn as openingTreeFromPgn } from '../../src/core/pgn';
import type { MoveNodeData, OpeningTree } from '../../src/core/types';
import { MockEngine } from './mockEngine';
import { ScriptedTransport } from './engineHelpers';
import { START_FEN } from '../../src/core/chessutil';

const seeded = (seq: number[]) => {
  let i = 0;
  return () => seq[i++ % seq.length]!;
};
const line = (move: string, cp: number, rank = 1): EngineLine => ({ move, score: { cp }, pv: [move], depth: 5, rank });

describe('evaluation in plain words', () => {
  const W = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const B = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1';
  it('uses steps of equal, slightly better, better and winning, for either side', () => {
    expect(describeEval(W, { cp: 10 })).toMatchObject({ word: 'equal', key: 'evalEqual' });
    expect(describeEval(W, { cp: 60 })).toMatchObject({ side: 'white', key: 'evalSlightWhite' });
    expect(describeEval(W, { cp: 150 })).toMatchObject({ side: 'white', key: 'evalBetterWhite' });
    expect(describeEval(W, { cp: 400 })).toMatchObject({ side: 'white', key: 'evalWinningWhite' });
    expect(describeEval(W, { cp: -400 })).toMatchObject({ side: 'black', key: 'evalWinningBlack' });
  });
  it('reads the score for the side to move: +150 for Black to move is good for Black', () => {
    expect(describeEval(B, { cp: 150 })).toMatchObject({ side: 'black', key: 'evalBetterBlack' });
    expect(describeEval(B, { cp: -60 })).toMatchObject({ side: 'white', key: 'evalSlightWhite' });
  });
  it('says who mates, and in how many moves', () => {
    expect(describeEval(W, { mate: 3 })).toMatchObject({ side: 'white', word: 'mate', key: 'evalMateWhite', mateIn: 3 });
    expect(describeEval(B, { mate: 2 })).toMatchObject({ side: 'black', key: 'evalMateBlack', mateIn: 2 });
    expect(describeEval(W, { mate: -2 })).toMatchObject({ side: 'black', key: 'evalMateBlack' });
  });
  it('gives the number for the Advanced view from White’s point of view', () => {
    expect(scoreNumber(W, { cp: 35 })).toBe('+0.35');
    expect(scoreNumber(B, { cp: 35 })).toBe('-0.35');
    expect(scoreNumber(W, { mate: 4 })).toBe('+M4');
    expect(scoreNumber(B, { mate: 4 })).toBe('-M4'.replace('-', '-'));
  });
});

describe('level table', () => {
  it('has twelve steps from 400 to 3000, in order', () => {
    expect(LEVELS.map((l) => l.elo)).toEqual([400, 600, 800, 1000, 1200, 1400, 1600, 1800, 2000, 2200, 2500, 3000]);
  });
  it('uses the engine’s own limiter from 1320 up, and the shallow search + weakened pick below', () => {
    for (const l of LEVELS) {
      if (l.elo >= 1400 && l.elo <= 2500) {
        expect(l.limitElo, `level ${l.elo}`).toBe(l.elo);
        expect(l.windowCp).toBeUndefined();
        expect(l.multipv).toBe(1);
      } else if (l.elo < 1320) {
        expect(l.limitElo).toBeUndefined();
        expect(l.skill).toBeDefined();
        expect(l.windowCp).toBeGreaterThan(0);
        expect(l.multipv).toBeGreaterThanOrEqual(4);
        expect(l.nodes).toBeDefined();
      }
    }
    expect(levelParams(3000).limitElo).toBeUndefined(); // the top level is simply full strength
  });
  it('gets steadily weaker: shallower, fewer positions, and more room for slips', () => {
    const weak = LEVELS.filter((l) => l.elo < 1320);
    for (let i = 1; i < weak.length; i++) {
      expect(weak[i]!.depth).toBeGreaterThanOrEqual(weak[i - 1]!.depth);
      expect(weak[i]!.windowCp!).toBeLessThanOrEqual(weak[i - 1]!.windowCp!);
      expect(weak[i]!.temperatureCp!).toBeLessThanOrEqual(weak[i - 1]!.temperatureCp!);
    }
    for (let i = 1; i < LEVELS.length; i++) expect(LEVELS[i]!.depth).toBeGreaterThanOrEqual(LEVELS[i - 1]!.depth);
  });
  it('finds the nearest row for a number that is not in the table', () => {
    expect(levelParams(1190).elo).toBe(1200);
    expect(levelParams(100).elo).toBe(400);
    expect(levelParams(9999).elo).toBe(3000);
  });
  it('turns a level into what is sent to the engine', () => {
    expect(searchOptions(levelParams(800))).toMatchObject({ depth: 3, nodes: 800, multipv: 5, strength: { skill: 4 } });
    expect(searchOptions(levelParams(1800))).toMatchObject({ multipv: 1, strength: { limitElo: 1800 } });
    expect(searchOptions(levelParams(3000)).strength).toBeUndefined();
  });
  it('thinks a natural while, longer at low levels, and shorter when the clock is short', () => {
    expect(thinkDelay(levelParams(400), () => 0)).toBe(900);
    expect(thinkDelay(levelParams(400), () => 0.999)).toBeGreaterThan(2100);
    expect(thinkDelay(levelParams(3000), () => 0)).toBeLessThan(thinkDelay(levelParams(400), () => 0));
    expect(thinkDelay(levelParams(400), () => 0.5, 5000)).toBe(200);
    expect(thinkDelay(levelParams(400), () => 0.5, 100)).toBe(100);
  });
  it('picks Lichess rating groups that surround the level', () => {
    expect(ratingGroupsFor(400)).toEqual([0]);
    expect(ratingGroupsFor(1200)).toEqual([1200]);
    expect(ratingGroupsFor(1500)).toEqual([1400, 1600]);
    expect(ratingGroupsFor(3000)).toEqual([2500]);
  });
});

describe('choosing a move at a weak level', () => {
  const lines = [line('e2e4', 30), line('d2d4', 20, 2), line('g1f3', 0, 3), line('h2h4', -250, 4), line('f2f3', -900, 5)];
  it('always plays the best move at the levels that use the engine’s own limiter', () => {
    expect(pickMove(lines, levelParams(1800), () => 0.99)!.move).toBe('e2e4');
  });
  it('never picks a move outside the window, so no hanging the queen out of the blue', () => {
    const lv = levelParams(800); // window 260
    const seen = new Set<string>();
    for (let i = 0; i < 400; i++) seen.add(pickMove(lines, lv, () => (i + 0.5) / 400)!.move);
    expect(seen.has('f2f3')).toBe(false); // -900
    expect(seen.has('h2h4')).toBe(false); // 280 worse than the best, outside 260
    expect(seen.has('e2e4')).toBe(true);
  });
  it('is more willing to slip at lower levels and favours good moves', () => {
    const share = (elo: number) => {
      let best = 0;
      for (let i = 0; i < 1000; i++) if (pickMove(lines, levelParams(elo), () => (i + 0.5) / 1000)!.move === 'e2e4') best++;
      return best / 1000;
    };
    expect(share(400)).toBeLessThan(share(1200));
    expect(share(1200)).toBeGreaterThan(0.4);
  });
  it('plays a mate in one when there is one, whatever the level', () => {
    const mate: EngineLine = { move: 'd1h5', score: { mate: 1 }, pv: ['d1h5'], depth: 3, rank: 1 };
    for (let i = 0; i < 20; i++) expect(pickMove([mate, line('a2a3', 0, 2), line('b2b3', -50, 3)], levelParams(400), () => i / 20)!.move).toBe('d1h5');
  });
  it('handles no lines and one line', () => {
    expect(pickMove([], levelParams(400))).toBeUndefined();
    expect(pickMove([line('e2e4', 0)], levelParams(400))!.move).toBe('e2e4');
  });
});

describe('human opening moves', () => {
  const mv = (san: string, total: number) => ({ san, uci: san, white: 0, draws: 0, black: 0, total });
  it('chooses by how often a move is played, with chance', () => {
    const moves = [mv('e4', 600), mv('d4', 300), mv('c4', 100)];
    expect(humanOpeningMove(moves, () => 0)!.san).toBe('e4');
    expect(humanOpeningMove(moves, () => 0.7)!.san).toBe('d4');
    expect(humanOpeningMove(moves, () => 0.95)!.san).toBe('c4');
    const counts: Record<string, number> = {};
    for (let i = 0; i < 1000; i++) {
      const m = humanOpeningMove(moves, () => (i + 0.5) / 1000)!.san;
      counts[m] = (counts[m] ?? 0) + 1;
    }
    expect(counts.e4).toBeGreaterThan(counts.d4!);
    expect(counts.d4).toBeGreaterThan(counts.c4!);
  });
  it('leaves the move to the engine when there are too few games or only oddities', () => {
    expect(humanOpeningMove([mv('e4', HUMAN_MIN_POSITION_GAMES - 1)])).toBeUndefined();
    expect(humanOpeningMove([])).toBeUndefined();
    expect(humanOpeningMove([mv('e4', 1000), mv('a3', 5)], () => 0.999)!.san).toBe('e4'); // 0.5 % of the games is not chosen
  });
});

describe('draw offers', () => {
  it('are accepted only late in the game and when the position is really level', () => {
    expect(acceptsDraw(0, DRAW_MIN_PLY)).toBe(true);
    expect(acceptsDraw(-DRAW_MAX_CP, DRAW_MIN_PLY + 10)).toBe(true);
    expect(acceptsDraw(0, DRAW_MIN_PLY - 1)).toBe(false);
    expect(acceptsDraw(DRAW_MAX_CP + 1, 100)).toBe(false);
    expect(acceptsDraw(-300, 100)).toBe(false);
    expect(acceptsDraw(undefined, 100)).toBe(false);
    expect(acceptsDraw(0, 100, 3)).toBe(false);
  });
});

describe('a game', () => {
  const play = (ucis: string[], g: GameState = newGame()) => ucis.reduce<GameState>((acc, u) => playMove(acc, u) ?? acc, g);
  it('plays moves, keeps track of whose turn it is, and refuses illegal moves', () => {
    let g = newGame();
    expect(sideToMove(g)).toBe('white');
    g = playMove(g, 'e2e4')!;
    expect(sideToMove(g)).toBe('black');
    expect(g.moves[0]).toMatchObject({ san: 'e4', by: 'white' });
    expect(playMove(g, 'e2e4')).toBeUndefined();
  });
  it('ends in checkmate with the winner', () => {
    const g = play(['f2f3', 'e7e5', 'g2g4', 'd8h4']);
    expect(g.end).toEqual({ result: '0-1', reason: 'checkmate', winner: 'black' });
    expect(playMove(g, 'a2a3')).toBeUndefined();
  });
  it('ends in stalemate, with a dead position, and by the fifty-move rule', () => {
    expect(detectEnd({ startFen: '7k/5Q2/6K1/8/8/8/8/8 b - - 0 1', moves: [] })).toEqual({ result: '1/2-1/2', reason: 'stalemate' });
    expect(detectEnd({ startFen: '8/8/8/4k3/8/8/4K3/8 w - - 0 1', moves: [] })).toEqual({ result: '1/2-1/2', reason: 'insufficient' });
    expect(detectEnd({ startFen: '8/8/8/4k3/8/8/4K2R/8 w - - 100 80', moves: [] })).toEqual({ result: '1/2-1/2', reason: 'fifty' });
  });
  it('ends when the same position has come up three times', () => {
    const g = play(['g1f3', 'g8f6', 'f3g1', 'f6g8', 'g1f3', 'g8f6', 'f3g1', 'f6g8']);
    expect(g.end).toEqual({ result: '1/2-1/2', reason: 'repetition' });
    expect(g.moves).toHaveLength(8);
    expect(play(['g1f3', 'g8f6', 'f3g1', 'f6g8']).end).toBeUndefined();
  });
  it('can be resigned, drawn by agreement, and lost on time (a draw when the other side cannot mate)', () => {
    expect(resign(newGame(), 'white').end).toEqual({ result: '0-1', reason: 'resigned', winner: 'black' });
    expect(agreeDraw(newGame()).end).toEqual({ result: '1/2-1/2', reason: 'agreed' });
    expect(timeout(newGame(), 'black').end).toEqual({ result: '1-0', reason: 'timeout', winner: 'white' });
    expect(timeout(newGame('8/8/8/4k3/8/8/4K3/7b b - - 0 1'), 'black').end?.result).toBe('1/2-1/2'); // White has only a king
    expect(timeout(resign(newGame(), 'white'), 'black').end?.reason).toBe('resigned'); // the first ending stands
  });
  it('takes moves back but not past the start', () => {
    const g = play(['e2e4', 'e7e5', 'g1f3']);
    expect(takeBack(g, 2).moves.map((m) => m.san)).toEqual(['e4']);
    expect(takeBack(g, 10).moves).toEqual([]);
    expect(currentFen(takeBack(g, 3))).toBe(START_FEN);
  });
  it('writes a PGN with players, result, a starting position and hints', () => {
    const g = resign(play(['e2e4', 'e7e5']), 'black');
    const pgn = gamePgn(g, { white: 'You', black: 'Computer (800)', date: new Date(2026, 4, 3), opening: "King's Pawn Game" });
    expect(pgn).toContain('[White "You"]');
    expect(pgn).toContain('[Black "Computer (800)"]');
    expect(pgn).toContain('[Date "2026.05.03"]');
    expect(pgn).toContain('[Result "1-0"]');
    expect(pgn).toContain('1. e4 e5 1-0');
    const hinted = playMove(playMove(newGame(), 'e2e4')!, 'e7e5', { hinted: true })!;
    expect(gamePgn(hinted, { white: 'a', black: 'b' })).toContain('e5 { hint used }');
    const fenGame = playMove(newGame('8/8/8/4k3/8/8/4P3/4K3 w - - 0 1'), 'e2e4')!;
    expect(gamePgn(fenGame, { white: 'a', black: 'b' })).toContain('[FEN "8/8/8/4k3/8/8/4P3/4K3 w - - 0 1"]');
  });
  it('has clocks of 5+3, 10+5 and 15+10, with the increment added after a move', () => {
    expect(CLOCKS.map((c) => `${c.minutes}+${c.incrementSeconds}`)).toEqual(['5+3', '10+5', '15+10']);
    expect(afterMoveMs(100_000, CLOCKS[0]!)).toBe(103_000);
    expect(formatClock(299_100)).toBe('5:00');
    expect(formatClock(61_000)).toBe('1:01');
    expect(formatClock(-5)).toBe('0:00');
  });
});

describe('what a move loses', () => {
  it('calls small losses good and sorts the rest by the constants', () => {
    expect(classifyLoss(INACCURACY_CP - 1)).toBe('good');
    expect(classifyLoss(INACCURACY_CP)).toBe('inaccuracy');
    expect(classifyLoss(MISTAKE_CP - 1)).toBe('inaccuracy');
    expect(classifyLoss(MISTAKE_CP)).toBe('mistake');
    expect(classifyLoss(BLUNDER_CP - 1)).toBe('mistake');
    expect(classifyLoss(BLUNDER_CP)).toBe('blunder');
  });
  it('compares the best before with what the move gave (the next score is the other side’s)', () => {
    expect(moveLoss({ cp: 30 }, { cp: -20 })).toBe(10); // 30 -> 20
    expect(moveLoss({ cp: 30 }, { cp: 400 })).toBe(430); // gave the opponent +4
    expect(moveLoss({ cp: 30 }, { cp: -200 })).toBe(0); // a better move than the engine thought
    expect(moveLoss({ cp: 900 }, { cp: -600 })).toBe(0); // 9 pawns up -> 6 up: still winning, nothing lost
    expect(moveLoss({ cp: 200 }, { mate: 2 })).toBe(700); // walked into a mate: counted at the cut-off
    expect(moveLoss({ mate: 2 }, { cp: 100 })).toBe(600); // let a forced mate go
  });
});

describe('reviewing a game', () => {
  it('marks the moves that lose most, with the better move, and leaves the best moves alone', async () => {
    // 1.e4 e5 2.Qh5 (a mistake in this mock) Nc6 3.Bc4 Nf6?? 4.Qxf7#
    const sans = ['e4', 'e5', 'Qh5', 'Nc6', 'Bc4', 'Nf6', 'Qxf7#'];
    const ucis = ['e2e4', 'e7e5', 'd1h5', 'b8c6', 'f1c4', 'g8f6', 'h5f7'];
    const { playLine } = await import('../../src/core/engine');
    const fens = playLine(START_FEN, ucis).fens;
    const epdOf = (f: string) => f.split(' ').slice(0, 4).join(' ');
    const table: Record<string, { cp?: number; mate?: number; pv?: string[] }> = {
      [epdOf(START_FEN)]: { cp: 30, pv: ['e2e4'] },
      [epdOf(fens[0]!)]: { cp: 30, pv: ['e7e5'] }, // Black to move
      [epdOf(fens[1]!)]: { cp: 35, pv: ['g1f3'] }, // White: best was Nf3, Qh5 is played
      [epdOf(fens[2]!)]: { cp: 25, pv: ['b8c6'] }, // Black to move after Qh5: slightly better for Black (so Qh5 lost 60)
      [epdOf(fens[3]!)]: { cp: 25, pv: ['f1c4'] },
      [epdOf(fens[4]!)]: { cp: 10, pv: ['g8f6'] }, // Black to move, plays Nf6: the best according to this mock
      [epdOf(fens[5]!)]: { mate: 1, pv: ['h5f7'] },
      [epdOf(fens[6]!)]: { cp: 0, pv: [] }, // checkmated: no lines
    };
    // make 3...Nf6 a blunder: Black's best here was Nd4/Qe7, shown by a better score for the side to move
    table[epdOf(fens[4]!)] = { cp: 20, pv: ['d8e7'] };
    const out = (await reviewGame(new MockEngine(table), START_FEN, ucis.map((u, i) => ({ san: sans[i]!, uci: u, fen: fens[i]!, by: i % 2 === 0 ? 'white' : 'black' }))))!;
    expect(out.map((e) => e.kind)).toEqual(['good', 'good', 'inaccuracy', 'good', 'good', 'blunder', 'good']);
    expect(out[2]).toMatchObject({ san: 'Qh5', best: 'Nf3', bestUci: 'g1f3', by: 'white' });
    expect(out[5]).toMatchObject({ san: 'Nf6', best: 'Qe7', by: 'black' });
    expect(out[0]!.best).toBeUndefined();
  });
  it('can be stopped', async () => {
    const sig = { aborted: true };
    expect(await reviewGame(new MockEngine({}), START_FEN, [], { signal: sig })).toBeUndefined();
  });
});

// ------------------------------------------------------------- repertoire

function tree(color: 'white' | 'black', pgn: string): OpeningTree {
  return openingTreeFromPgn(pgn, color)!;
}
const rep = (id: number, name: string, color: 'white' | 'black', pgn: string) => ({ id, name, tree: tree(color, pgn) });
const m = (...sans: string[]) => {
  const ucis: Record<string, string> = { e4: 'e2e4', e5: 'e7e5', Nf3: 'g1f3', Nc6: 'b8c6', Bc4: 'f1c4', Bb5: 'f1b5', d4: 'd2d4', c5: 'c7c5', Nf6: 'g8f6', a6: 'a7a6', Bc5: 'f8c5', d5: 'd7d5', c6: 'c7c6' };
  return sans.map((san) => ({ san, uci: ucis[san]! }));
};

describe('opening check after a game', () => {
  const italian = rep(1, 'Italian', 'white', '1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 *');
  const ruy = rep(2, 'Ruy', 'white', '1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 *');
  const caro = rep(3, 'Caro-Kann', 'black', '1. e4 c6 2. d4 d5 *');
  it('says the user left the repertoire, with the moves it had', () => {
    const r = openingCheck('white', m('e4', 'e5', 'Nf3', 'Nc6', 'd4'), [italian]);
    expect(r).toMatchObject({ kind: 'user', openingId: 1, ply: 5, played: 'd4' });
    if (r.kind === 'user') expect(r.expected.map((e) => e.san)).toEqual(['Bc4']);
  });
  it('says the opponent left the repertoire when it was their move', () => {
    const r = openingCheck('white', m('e4', 'e5', 'Nf3', 'Nf6'), [italian]);
    expect(r).toMatchObject({ kind: 'opponent', openingId: 1, ply: 4, played: 'Nf6' });
  });
  it('picks the opening the game followed furthest, and the preferred one when it ties', () => {
    expect(openingCheck('white', m('e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6'), [italian, ruy])).toMatchObject({ kind: 'followed', openingId: 2, plies: 6 });
    expect(openingCheck('white', m('e4', 'e5', 'd4'), [italian, ruy], 2)).toMatchObject({ openingId: 2 });
    expect(openingCheck('white', m('e4', 'e5', 'd4'), [italian, ruy], 1)).toMatchObject({ openingId: 1 });
  });
  it('only looks at repertoires for the colour the user played', () => {
    expect(openingCheck('black', m('e4', 'c6', 'd4', 'd5'), [italian, caro])).toMatchObject({ kind: 'followed', openingId: 3 });
    expect(openingCheck('white', m('e4', 'c6'), [caro])).toEqual({ kind: 'none' });
  });
  it('says nothing when the game never started like a line, unless an opening was being practised', () => {
    expect(openingCheck('white', m('d4', 'd5'), [italian])).toEqual({ kind: 'none' });
    expect(openingCheck('white', m('d4', 'd5'), [italian], 1)).toMatchObject({ kind: 'user', ply: 1, played: 'd4' });
    expect(openingCheck('white', [], [italian])).toEqual({ kind: 'none' });
  });
  it('is quiet when the line simply ended and the game went on', () => {
    expect(openingCheck('white', m('e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5', 'd4'), [italian])).toMatchObject({ kind: 'followed', plies: 6 });
  });
  it('follows a book line only while the game is exactly the line', () => {
    const line = ['e2e4', 'e7e5', 'g1f3'];
    expect(bookMove(line, [])).toBe('e2e4');
    expect(bookMove(line, ['e2e4'])).toBe('e7e5');
    expect(bookMove(line, ['e2e4', 'c7c5'])).toBeUndefined();
    expect(bookMove(line, line)).toBeUndefined();
    const r = randomLine(italian.tree, seeded([0]));
    expect(r.sans).toEqual(['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5']);
  });
  it('picks among the branches of a tree', () => {
    const t = tree('white', '1. e4 (1. d4) e5 *');
    expect(randomLine(t, seeded([0])).sans[0]).toBe('e4');
    expect(randomLine(t, seeded([0.9])).sans[0]).toBe('d4');
  });
});

describe('putting a line into a repertoire', () => {
  const t = tree('white', '1. e4 e5 2. Nf3 *');
  it('follows what is there and adds the rest, with the right owner of each move', () => {
    const r = mergeLine(t, ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5'])!;
    expect(r.added.map((n) => [n.id, n.parent, n.san, n.isUserMove])).toEqual([
      [4, 3, 'Nc6', false],
      [5, 4, 'Bb5', true],
    ]);
    expect(r.end).toBe(5);
    expect(r.added[1]!.fenBefore).toBe(r.added[0]!.fen);
    expect(t.nodes).toHaveLength(4); // the caller's tree is untouched
  });
  it('adds nothing for a line that is already there, and fails on an illegal move', () => {
    expect(mergeLine(t, ['e2e4', 'e7e5'])).toMatchObject({ added: [], end: 2 });
    expect(mergeLine(t, ['e2e4', 'e7e4'])).toBeUndefined();
  });
  it('adds a branch next to an existing move', () => {
    const r = mergeLine(t, ['d2d4'])!;
    expect(r.added).toHaveLength(1);
    expect(r.added[0]).toMatchObject({ parent: 0, san: 'd4', isUserMove: true });
    const next = mergeLine(t, ['e2e4', 'e7e5', 'g1f3', 'b8c6'], 3);
    expect(next).toBeUndefined(); // from node 3 the line must start with Black's move: e2e4 is not legal there
  });
  it('can build on from a node, which is what "build on from here" needs after the opponent’s surprise', () => {
    const r = mergeLine(t, ['g8f6'], 3)!; // 2...Nf6 after 1.e4 e5 2.Nf3
    expect(r.added[0]).toMatchObject({ parent: 3, san: 'Nf6', isUserMove: false });
    const nodes: MoveNodeData[] = [...t.nodes, ...r.added];
    expect(nodes.at(-1)!.id).toBe(r.end);
  });
});

// ------------------------------------------------------------- engine: strength options and the queue

describe('engine options and queue (scripted engine)', () => {
  const script = (cmd: string, emit: (l: string) => void) => {
    if (cmd === 'uci') emit('uciok');
    if (cmd === 'isready') emit('readyok');
    if (cmd.startsWith('go')) {
      emit('info depth 3 multipv 1 score cp 10 pv e2e4 e7e5');
      emit('bestmove e2e4');
    }
  };
  it('sends the engine’s limiter for strong levels, the skill level for weak ones, and resets afterwards', async () => {
    const t = new ScriptedTransport(script);
    const e = new UciEngine(t);
    const fen = START_FEN;
    await e.analyse(fen, { depth: 8, strength: { limitElo: 1600 } });
    expect(t.sent).toContain('setoption name UCI_LimitStrength value true');
    expect(t.sent).toContain('setoption name UCI_Elo value 1600');
    await e.analyse(fen, { depth: 3, nodes: 800, strength: { skill: 4 } });
    expect(t.sent).toContain('setoption name UCI_LimitStrength value false');
    expect(t.sent).toContain('setoption name Skill Level value 4');
    expect(t.sent).toContain('go depth 3 nodes 800');
    await e.analyse(fen, { depth: 10 });
    expect(t.sent.filter((c) => c === 'setoption name Skill Level value 20')).toHaveLength(2); // with the limiter on, and again when the third search is back at full strength
    expect(t.sent.filter((c) => c === 'setoption name UCI_LimitStrength value false')).toHaveLength(2);
    const sends = t.sent.filter((c) => c.includes('UCI_Elo')).length;
    await e.analyse(fen, { depth: 10, strength: undefined });
    expect(t.sent.filter((c) => c.includes('UCI_Elo')).length).toBe(sends); // nothing is sent again when nothing changed
  });
  it('lets other work go before background work, and stops the background search that is running', async () => {
    let release: (() => void) | undefined;
    const t = new ScriptedTransport((cmd, emit) => {
      if (cmd === 'uci') emit('uciok');
      if (cmd === 'isready') emit('readyok');
      if (cmd.startsWith('go depth 18')) release = () => emit('bestmove e2e4'); // the background search runs until stopped
      else if (cmd.startsWith('go')) emit('bestmove d2d4');
      if (cmd === 'stop') release?.();
    });
    const e = new UciEngine(t);
    const order: string[] = [];
    const bg = e.analyse(START_FEN, { depth: 18, background: true }).then(() => order.push('background'));
    await new Promise((r) => setTimeout(r, 20));
    const bg2 = e.analyse(START_FEN, { depth: 17, background: true }).then(() => order.push('background 2'));
    const game = e.analyse(START_FEN, { depth: 5 }).then(() => order.push('game'));
    await Promise.all([bg, bg2, game]);
    expect(t.sent).toContain('stop');
    expect(order).toEqual(['background', 'game', 'background 2']);
  });
  it('reports lines while it searches', async () => {
    const t = new ScriptedTransport((cmd, emit) => {
      if (cmd === 'uci') emit('uciok');
      if (cmd === 'isready') emit('readyok');
      if (cmd.startsWith('go')) {
        emit('info depth 4 multipv 1 score cp 5 pv e2e4');
        emit('info depth 5 multipv 1 score cp 9 pv e2e4 e7e5');
        emit('bestmove e2e4');
      }
    });
    const seen: number[] = [];
    await new UciEngine(t).analyse(START_FEN, { depth: 5, onInfo: (ls) => seen.push(ls[0]!.depth) });
    expect(seen).toEqual([4, 5]);
  });
});
