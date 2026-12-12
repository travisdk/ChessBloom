import { afterAll, describe, expect, it } from 'vitest';
import { EngineError, UciEngine, parseBestMove, parseInfo, playLine, playUci, scoreValue, whiteScore, whiteShare } from '../../src/core/engine';
import { teaser } from '../../src/core/sentences';
import { LEVELS, levelParams, pickMove, searchOptions } from '../../src/core/strength';
import { ScriptedTransport, realStockfishTransport } from './engineHelpers';

describe('UCI parsing', () => {
  it('reads depth, rank, centipawn score and variation', () => {
    expect(parseInfo('info depth 12 seldepth 18 multipv 2 score cp -34 nodes 1000 nps 5000 time 20 pv e7e5 g1f3 b8c6')).toEqual({
      depth: 12,
      rank: 2,
      score: { cp: -34 },
      pv: ['e7e5', 'g1f3', 'b8c6'],
    });
  });
  it('reads mate scores, also negative ones', () => {
    expect(parseInfo('info depth 8 score mate 1 pv a1a8')?.score).toEqual({ mate: 1 });
    expect(parseInfo('info depth 8 score mate -2 pv a1a8 g8f8')?.score).toEqual({ mate: -2 });
  });
  it('ignores lines without an evaluation and variation, and bounds that are not final', () => {
    expect(parseInfo('info string NNUE evaluation using nn-xyz.nnue')).toBeUndefined();
    expect(parseInfo('info depth 3 currmove e2e4 currmovenumber 1')).toBeUndefined();
    expect(parseInfo('info depth 9 score cp 50 lowerbound pv e2e4')).toBeUndefined();
    expect(parseInfo('bestmove e2e4')).toBeUndefined();
  });
  it('reads the best move, and "none" when there is no legal move', () => {
    expect(parseBestMove('bestmove e2e4 ponder e7e5')).toBe('e2e4');
    expect(parseBestMove('bestmove (none)')).toBeNull();
    expect(parseBestMove('info depth 1')).toBeUndefined();
  });
  it('turns scores into comparable numbers and into White-relative ones', () => {
    expect(scoreValue({ mate: 3 })).toBeGreaterThan(scoreValue({ cp: 3000 }));
    expect(scoreValue({ mate: 2 })).toBeGreaterThan(scoreValue({ mate: 5 }));
    expect(scoreValue({ mate: -2 })).toBeLessThan(scoreValue({ mate: -5 }));
    expect(whiteScore('8/8/8/8/8/8/8/K6k b - - 0 1', { cp: 40 })).toEqual({ cp: -40, mate: undefined });
    expect(whiteScore('8/8/8/8/8/8/8/K6k w - - 0 1', { cp: 40 })).toEqual({ cp: 40 });
    expect(whiteShare({ cp: 0 })).toBeCloseTo(0.5);
    expect(whiteShare({ cp: 300 })).toBeGreaterThan(0.75);
    expect(whiteShare({ mate: -1 })).toBe(0);
  });
});

describe('UciEngine over a scripted transport', () => {
  const script = (cmd: string, emit: (l: string) => void) => {
    if (cmd === 'uci') emit('uciok');
    if (cmd === 'isready') emit('readyok');
    if (cmd.startsWith('go')) {
      emit('info depth 5 multipv 1 score cp 10 pv e2e4 e7e5');
      emit('info depth 6 multipv 1 score cp 22 pv e2e4 c7c5');
      emit('info depth 6 multipv 2 score cp 15 pv d2d4 d7d5');
      emit('bestmove e2e4 ponder c7c5');
    }
  };
  it('starts the engine, sends the position and collects the deepest line of each rank', async () => {
    const t = new ScriptedTransport(script);
    const engine = new UciEngine(t);
    const a = await engine.analyse('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', { depth: 6, multipv: 2 });
    expect(a.lines.map((l) => [l.rank, l.move, l.score.cp, l.depth])).toEqual([
      [1, 'e2e4', 22, 6],
      [2, 'd2d4', 15, 6],
    ]);
    expect(t.sent).toContain('setoption name MultiPV value 2');
    expect(t.sent).toContain('go depth 6');
    expect(t.sent.some((c) => c.startsWith('position fen rnbqkbnr'))).toBe(true);
  });
  it('limits a search to the given moves and to a time', async () => {
    const t = new ScriptedTransport(script);
    const engine = new UciEngine(t);
    await engine.analyse('8/8/8/8/8/8/8/K6k w - - 0 1', { movetimeMs: 150, searchMoves: ['a1a2', 'a1b1'] });
    expect(t.sent).toContain('go movetime 150 searchmoves a1a2 a1b1');
  });
  it('runs one analysis at a time, in order', async () => {
    const t = new ScriptedTransport(script);
    const engine = new UciEngine(t);
    const [a, b] = await Promise.all([engine.analyse('8/8/8/8/8/8/8/K6k w - - 0 1', { depth: 3 }), engine.analyse('8/8/8/8/8/8/8/K6k b - - 0 1', { depth: 4 })]);
    expect(a.lines.length).toBeGreaterThan(0);
    expect(b.lines.length).toBeGreaterThan(0);
    const goes = t.sent.filter((c) => c.startsWith('go'));
    expect(goes).toEqual(['go depth 3', 'go depth 4']);
  });
  it('reports "no moves" as an empty result', async () => {
    const t = new ScriptedTransport((c, emit) => {
      if (c === 'uci') emit('uciok');
      if (c === 'isready') emit('readyok');
      if (c.startsWith('go')) emit('bestmove (none)');
    });
    expect((await new UciEngine(t).analyse('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1', { depth: 3 })).lines).toEqual([]);
  });
  it('fails clearly, and quickly, when the engine cannot run', async () => {
    const t = new ScriptedTransport(() => undefined);
    const engine = new UciEngine(t);
    const p = engine.analyse('8/8/8/8/8/8/8/K6k w - - 0 1', { depth: 3 });
    queueMicrotask(() => t.fail('could not load'));
    await expect(p).rejects.toBeInstanceOf(EngineError);
    await expect(engine.analyse('8/8/8/8/8/8/8/K6k w - - 0 1', { depth: 3 })).rejects.toThrow('could not load');
  });
});

describe('moves helpers', () => {
  it('plays UCI moves including castling and promotion', () => {
    expect(playUci('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1', 'e1g1')?.san).toBe('O-O');
    expect(playUci('r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 1', 'e8c8')?.san).toBe('O-O-O');
    expect(playUci('8/P6k/8/8/8/8/8/K7 w - - 0 1', 'a7a8q')?.san).toBe('a8=Q');
    expect(playUci('8/8/8/8/8/8/8/K6k w - - 0 1', 'a1a3')).toBeUndefined();
  });
  it('plays a line and stops at an illegal move', () => {
    const l = playLine('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', ['e2e4', 'e7e5', 'e1e8', 'g1f3']);
    expect(l.sans).toEqual(['e4', 'e5']);
    expect(l.fens).toHaveLength(2);
  });
});

describe('teaser (Wikibooks text cut at a sentence boundary)', () => {
  const long = 'One is first. Two is second. Three is third. Four is fourth.\nFive is in another paragraph.';
  it('shows the first three sentences and says there is more', () => {
    const t = teaser(long);
    expect(t.head).toEqual(['One is first. Two is second. Three is third.']);
    expect(t.truncated).toBe(true);
  });
  it('shows everything when the text is short', () => {
    const t = teaser('Only one. And two.');
    expect(t).toEqual({ head: ['Only one. And two.'], truncated: false });
  });
  it('never cuts inside a sentence and drops a long third sentence', () => {
    const third = 'This third sentence is very long. '.repeat(1) + 'x'.repeat(400) + '.';
    const t = teaser(`First here. Second here. ${third} Fourth.`);
    expect(t.head).toEqual(['First here. Second here.']);
    expect(t.truncated).toBe(true);
  });
  it('does not split at move numbers', () => {
    const t = teaser('After 4. Nxd4 Black is fine. Then 5. Nc3 is solid. And 6. Be3 follows. Seven.');
    expect(t.head[0]).toBe('After 4. Nxd4 Black is fine. Then 5. Nc3 is solid. And 6. Be3 follows.');
  });
  it('keeps the paragraph structure when the first paragraph is short', () => {
    const t = teaser('A first. \nB second. C third. D fourth.');
    expect(t.head).toEqual(['A first.', 'B second. C third.']);
    expect(t.truncated).toBe(true);
  });
});

describe('the real Stockfish (WebAssembly)', () => {
  const engine = new UciEngine(realStockfishTransport());
  afterAll(() => engine.dispose());

  it('finds a mate in one with a back-rank rook', async () => {
    const a = await engine.analyse('6k1/5ppp/8/8/8/8/5PPP/RR4K1 w - - 0 1', { depth: 8 });
    expect(a.lines[0]!.score.mate).toBe(1);
    expect(['a1a8', 'b1b8']).toContain(a.lines[0]!.move);
  }, 30_000);

  it("finds Scholar's mate (Qxf7#) in a known position", async () => {
    const a = await engine.analyse('r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4', { depth: 8 });
    expect(a.lines[0]!.move).toBe('h5f7');
    expect(a.lines[0]!.score.mate).toBe(1);
  }, 30_000);

  it('evaluates the start position as roughly equal and returns a variation', async () => {
    const a = await engine.analyse('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', { depth: 10, multipv: 3 });
    expect(a.lines).toHaveLength(3);
    expect(Math.abs(a.lines[0]!.score.cp ?? 9999)).toBeLessThan(120);
    expect(a.lines[0]!.pv.length).toBeGreaterThanOrEqual(3);
    expect(playLine('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', a.lines[0]!.pv).sans.length).toBe(a.lines[0]!.pv.length);
  }, 30_000);

  it('can evaluate one given move, and sees that a blunder is much worse than a good move', async () => {
    const fen = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2';
    const good = await engine.analyse(fen, { depth: 10, searchMoves: ['g1f3'] });
    const bad = await engine.analyse(fen, { depth: 10, searchMoves: ['f2f3'] });
    expect(good.lines[0]!.move).toBe('g1f3');
    expect(bad.lines[0]!.move).toBe('f2f3');
    expect(scoreValue(good.lines[0]!.score) - scoreValue(bad.lines[0]!.score)).toBeGreaterThan(60);
  }, 30_000);
});

describe('the real Stockfish at chosen levels', () => {
  const real = realStockfishTransport();
  const sent: string[] = [];
  const heard: string[] = [];
  const spy = {
    send: (c: string) => (sent.push(c), real.send(c)),
    onLine: (h: (l: string) => void) => real.onLine((l) => (heard.push(l), h(l))),
    close: () => real.close(),
  };
  const engine = new UciEngine(spy);
  afterAll(() => engine.dispose());
  const start = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

  it('accepts the limiter and the skill level, and still answers with a legal move at every level of the table', async () => {
    for (const lv of LEVELS) {
      const a = await engine.analyse(start, searchOptions(lv));
      expect(a.lines.length, `level ${lv.elo}`).toBeGreaterThan(0);
      expect(playUci(start, a.lines[0]!.move), `level ${lv.elo}`).toBeDefined();
      if (lv.multipv > 1) expect(a.lines.length, `level ${lv.elo}`).toBeGreaterThanOrEqual(Math.min(lv.multipv, 4));
    }
    // the parameters were really sent, and the engine knew every option
    expect(sent).toContain('setoption name UCI_LimitStrength value true');
    expect(sent).toContain('setoption name UCI_Elo value 1400');
    expect(sent).toContain('setoption name UCI_Elo value 2500');
    expect(sent).toContain('setoption name Skill Level value 0');
    expect(sent.some((c) => /^go depth 1 nodes 200\b/.test(c))).toBe(true);
    expect(heard.filter((l) => /no such option/i.test(l))).toEqual([]);
  }, 120_000);

  it('picks a mate in one at the lowest level, and plays at full strength again after a weak search', async () => {
    const fen = '6k1/5ppp/8/8/8/8/5PPP/RR4K1 w - - 0 1';
    const weak = await engine.analyse(fen, searchOptions(levelParams(400)));
    expect(pickMove(weak.lines, levelParams(400), () => 0.5)!.move).toMatch(/^(a1a8|b1b8)$/);
    const full = await engine.analyse(fen, { depth: 8 });
    expect(full.lines[0]!.score.mate).toBe(1);
  }, 60_000);
});
