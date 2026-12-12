import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { PuzzleRun, adjustLevel, pickPuzzle, solverColor, tacticsQuota } from '../../src/core/puzzle';
import { familySlug, unpackPuzzles } from '../../src/core/puzzleData';
import type { Puzzle, PuzzleFile } from '../../src/core/puzzleData';
import { Repos } from '../../src/data/repositories';
import { endOfLocalDay } from '../../src/core/srs';
import { BANDS, band, selectPuzzles } from '../../scripts/lib/select';
import type { Candidate } from '../../scripts/lib/select';
import { memoryDb } from './nodeDriver';

const mk = (id: string, fen: string, moves: string, rating = 1200, opening = ['Test Opening']): Puzzle => ({
  id,
  fen,
  moves: moves.split(' '),
  rating,
  gameUrl: `https://lichess.org/game${id}`,
  opening,
});

// Black moves first (the opponent), then White chases the king with rook checks (no mate).
const FEN_LONG = '4k3/8/8/8/8/8/4P3/R3K2R b KQ - 0 1';
const LONG = 'e8d8 a1a8 d8d7 h1h7';
// Two rooks on the back rank: both Ra8 and Rb8 mate. The opponent plays h5-h4 first.
const FEN_MATE = '6k1/5ppp/8/7p/8/8/8/RR4K1 b - - 0 1';

describe('puzzle flow', () => {
  it('plays the opponent first, then the user, who is the side NOT to move in the FEN', () => {
    const run = new PuzzleRun(mk('a', FEN_LONG, LONG));
    expect(run.color).toBe('white');
    expect(solverColor(FEN_LONG)).toBe('white');
    const first = run.start();
    expect(first.uci).toBe('e8d8');
    expect(run.fen.split(' ')[1]).toBe('w');
    expect(run.expected()).toBe('a1a8');
    expect(run.total).toBe(2);
  });

  it('handles several solution moves, with the app answering in between', () => {
    const run = new PuzzleRun(mk('a', FEN_LONG, LONG));
    run.start();
    const a = run.answer('a1a8');
    expect(a.kind).toBe('correct');
    if (a.kind === 'correct') {
      expect(a.reply?.uci).toBe('d8d7');
      expect(a.played.san).toBe('Ra8+');
    }
    expect(run.found).toBe(1);
    expect(run.finished).toBe(false);
    const b = run.answer('h1h7');
    expect(b.kind).toBe('solved');
    expect(run.finished).toBe(true);
    expect(run.failed).toBe(false);
  });

  it('a wrong move is refused and counts as a failure, but the puzzle can still be finished', () => {
    const run = new PuzzleRun(mk('a', FEN_LONG, LONG));
    run.start();
    expect(run.answer('a2a3')).toEqual({ kind: 'wrong' });
    expect(run.answer('a1a9' as string)).toEqual({ kind: 'wrong' }); // not even a move
    expect(run.expected()).toBe('a1a8'); // still waiting for the right move
    expect(run.failed).toBe(true);
    run.answer('a1a8');
    expect(run.answer('h1h7').kind).toBe('solved');
    expect(run.failed).toBe(true);
  });

  it('showing the solution counts as a failure', () => {
    const run = new PuzzleRun(mk('a', FEN_LONG, LONG));
    run.start();
    expect(run.reveal()).toBe('a1a8');
    expect(run.failed).toBe(true);
  });

  it('mate in one: any move that gives mate is accepted', () => {
    const solution = new PuzzleRun(mk('m1', FEN_MATE, 'h5h4 a1a8'));
    solution.start();
    expect(solution.answer('a1a8').kind).toBe('solved');
    expect(solution.failed).toBe(false);

    const other = new PuzzleRun(mk('m1', FEN_MATE, 'h5h4 a1a8'));
    other.start();
    const r = other.answer('b1b8'); // a different rook, also mate
    expect(r.kind).toBe('solved');
    expect(other.failed).toBe(false);
    if (r.kind === 'solved') expect(r.played.san).toBe('Rb8#');

    const notMate = new PuzzleRun(mk('m1', FEN_MATE, 'h5h4 a1a8'));
    notMate.start();
    expect(notMate.answer('a1a2').kind).toBe('wrong'); // legal but no mate
  });

  it('understands castling in both notations', () => {
    // opponent plays a quiet move, then White castles short: e1g1 (puzzle format) or e1h1 (king takes rook)
    const fen = 'r3k2r/pppppppp/8/8/8/8/PPPPPPPP/R3K2R b KQkq - 0 1';
    for (const uci of ['e1g1', 'e1h1']) {
      const run = new PuzzleRun(mk('c', fen, 'a7a6 e1g1'));
      run.start();
      expect(run.answer(uci).kind, uci).toBe('solved');
    }
  });

  it('the opponent may castle too, shown as a two-square king move', () => {
    const fen = 'r3k2r/pppppppp/8/8/8/8/PPPPPPPP/R3K2R b KQkq - 0 1';
    const run = new PuzzleRun(mk('c2', fen, 'e8g8 e1g1'));
    const first = run.start();
    expect(first.uci).toBe('e8g8');
    expect(first.san).toBe('O-O');
    expect(run.fen.startsWith('r4rk1/')).toBe(true);
    const mine = run.answer('e1g1');
    expect(mine.kind).toBe('solved');
    if (mine.kind === 'solved') expect(mine.played.uci).toBe('e1g1');

    const reply = new PuzzleRun(mk('c3', fen, 'a7a6 e1g1 e8c8 h1h2'));
    reply.start();
    const a = reply.answer('e1g1');
    expect(a.kind).toBe('correct');
    if (a.kind === 'correct') expect(a.reply?.uci).toBe('e8c8');
  });

  it('a promotion square match counts even if the board promoted to a queen', () => {
    const run = new PuzzleRun(mk('p', '8/P6k/8/8/8/8/8/K7 b - - 0 1', 'h7h6 a7a8n'));
    run.start();
    expect(run.answer('a7a8q').kind).toBe('solved');
  });
});

describe('level and picking', () => {
  it('goes up after a solved puzzle and down after a failed one, more for surprises', () => {
    expect(adjustLevel(1200, 1200, true)).toBeGreaterThan(1200);
    expect(adjustLevel(1200, 1200, false)).toBeLessThan(1200);
    expect(adjustLevel(1200, 1800, true) - 1200).toBeGreaterThan(adjustLevel(1200, 800, true) - 1200);
    expect(1200 - adjustLevel(1200, 800, false)).toBeGreaterThan(1200 - adjustLevel(1200, 1800, false));
    expect(adjustLevel(600, 600, false)).toBe(600);
    expect(adjustLevel(2600, 2600, true)).toBe(2600);
  });
  it('picks puzzles near the level and skips the ones already seen', () => {
    const pool = [600, 900, 1100, 1190, 1210, 1250, 1300, 1800, 2200].map((r) => mk(`p${r}`, FEN_MATE, 'h5h4 a1a8', r));
    for (let i = 0; i < 20; i++) {
      const p = pickPuzzle(pool, 1200, new Set(), () => i / 20)!;
      expect(Math.abs(p.rating - 1200)).toBeLessThanOrEqual(100);
    }
    const seen = new Set(['p1190', 'p1210', 'p1250', 'p1100', 'p1300']);
    for (let i = 0; i < 10; i++) expect(seen.has(pickPuzzle(pool, 1200, seen, () => i / 10)!.id)).toBe(false);
    expect(pickPuzzle(pool, 1200, new Set(pool.map((p) => p.id)))).toBeUndefined();
    expect(pickPuzzle([], 1200, new Set())).toBeUndefined();
  });
  it('limits the tactics in "Train now" to a few a day', () => {
    expect(tacticsQuota(12, 0, 5)).toBe(5);
    expect(tacticsQuota(12, 3, 5)).toBe(2);
    expect(tacticsQuota(12, 5, 5)).toBe(0);
    expect(tacticsQuota(2, 0, 5)).toBe(2);
    expect(tacticsQuota(9, 0, 0)).toBe(0);
    expect(tacticsQuota(0, 0, 5)).toBe(0);
  });
});

describe('puzzle cards', () => {
  const NOW = new Date('2026-03-10T10:00:00').getTime();
  const DAY = 24 * 3600 * 1000;
  let repos: Repos;
  beforeEach(async () => {
    repos = new Repos(await memoryDb());
  });
  const puzzle = mk('abc', FEN_MATE, 'h5h4 a1a8', 1100, ['Sicilian Defense', 'Najdorf Variation']);

  it('a puzzle solved without a mistake is not shown again, and creates no card', async () => {
    await repos.puzzles.recordNew(puzzle, 'white', true, NOW, 0.9);
    expect((await repos.puzzles.knownIds()).has('abc')).toBe(true);
    expect(await repos.puzzles.counts()).toEqual({ solved: 1, cards: 0 });
    expect(await repos.puzzles.due(NOW + 400 * DAY)).toEqual([]);
  });

  it('a failed puzzle becomes a card that comes back later, with everything needed to play it', async () => {
    await repos.puzzles.recordNew(puzzle, 'white', false, NOW, 0.9);
    expect(await repos.puzzles.counts()).toEqual({ solved: 0, cards: 1 });
    expect(await repos.puzzles.due(NOW)).toEqual([]); // not today
    const later = await repos.puzzles.due(NOW + 3 * DAY);
    expect(later).toHaveLength(1);
    expect(later[0]!.puzzle).toEqual(puzzle);
    expect(later[0]!.color).toBe('white');
    expect(later[0]!.state.due).toBeGreaterThan(endOfLocalDay(NOW));
    expect((await repos.puzzles.knownIds()).has('abc')).toBe(true); // not offered as new either
  });

  it('reviewing: solved cleanly it moves further out, missed it returns soon; reviews count against the day', async () => {
    await repos.puzzles.recordNew(puzzle, 'white', false, NOW, 0.9);
    const d1 = NOW + 2 * DAY;
    expect(await repos.puzzles.reviewsToday(d1)).toBe(0);
    await repos.puzzles.recordReview('abc', true, d1, 0.9);
    const afterGood = (await repos.puzzles.due(d1 + 400 * DAY))[0]!;
    expect(afterGood.state.due).toBeGreaterThan(d1 + 2 * DAY);
    expect(await repos.puzzles.reviewsToday(d1)).toBe(1);
    expect(await repos.puzzles.dueCount(d1)).toBe(0);

    const d2 = afterGood.state.due;
    await repos.puzzles.recordReview('abc', false, d2, 0.9);
    const afterAgain = (await repos.puzzles.due(d2 + 400 * DAY))[0]!;
    expect(afterAgain.state.due).toBeLessThan(afterGood.state.due + (afterGood.state.due - d1));
    expect(afterAgain.fails).toBe(2);
  });
});

describe('selecting puzzles for the data file', () => {
  let n = 0;
  const cand = (group: string[], rating: number, color: 'white' | 'black', popularity = 90, plays = 1000): Candidate => ({
    id: `c${n++}`,
    fen: 'x',
    moves: 'a1a2 a2a3',
    rating,
    game: 'g',
    popularity,
    plays,
    color,
    group: group.join(' › '),
    path: group,
  });

  it('keeps at most 60 per variant and 300 per family, spread over ratings and both colours', () => {
    const all: Candidate[] = [];
    // one variant with plenty of puzzles in every rating band and colour
    for (let r = 700; r < 2500; r += 25) for (const c of ['white', 'black'] as const) all.push(cand(['Sicilian Defense', 'Najdorf Variation'], r, c, 85 + (r % 15)));
    // three more variants of the same family
    for (let v = 0; v < 3; v++) for (let r = 700; r < 2500; r += 50) all.push(cand(['Sicilian Defense', `Variant ${v}`], r, v % 2 ? 'white' : 'black'));
    const out = selectPuzzles(all, { perVariant: 60, perFamily: 300 });
    const sicilian = out.get('Sicilian Defense')!;
    expect(sicilian.length).toBeLessThanOrEqual(300);
    for (const g of new Set(sicilian.map((p) => p.group))) expect(sicilian.filter((p) => p.group === g).length).toBeLessThanOrEqual(60);
    const najdorf = sicilian.filter((p) => p.group.endsWith('Najdorf Variation'));
    expect(najdorf).toHaveLength(60);
    expect(new Set(najdorf.map((p) => band(p.rating))).size).toBe(BANDS.length);
    expect(najdorf.filter((p) => p.color === 'white').length).toBeGreaterThanOrEqual(25);
    expect(najdorf.filter((p) => p.color === 'black').length).toBeGreaterThanOrEqual(25);
  });

  it('prefers the most popular puzzles, takes small groups whole, and caps the family fairly', () => {
    const pop = [cand(['French Defense'], 1200, 'white', 99), cand(['French Defense'], 1210, 'white', 70)];
    expect(selectPuzzles(pop, { perVariant: 1, perFamily: 300 }).get('French Defense')!.map((p) => p.popularity)).toEqual([99]);
    const small = [cand(['Dutch Defense', 'Leningrad'], 1500, 'black'), cand(['Dutch Defense', 'Stonewall'], 1500, 'black')];
    expect(selectPuzzles(small, { perVariant: 60, perFamily: 300 }).get('Dutch Defense')).toHaveLength(2);
    const many: Candidate[] = [];
    for (let v = 0; v < 10; v++) for (let i = 0; i < 40; i++) many.push(cand(['Pirc Defense', `V${v}`], 800 + i * 30, 'white'));
    const picked = selectPuzzles(many, { perVariant: 40, perFamily: 100 }).get('Pirc Defense')!;
    expect(picked).toHaveLength(100);
    expect(new Set(picked.map((p) => p.group)).size).toBe(10); // every variant gets a share
  });
});

describe('the generated puzzle files', () => {
  const dir = join(__dirname, '../../src/data/puzzles');
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.startsWith('fam-')) : [];
  it('is small enough, filed by family, and every solution is playable', () => {
    expect(files.length).toBeGreaterThan(20);
    let bytes = 0;
    let total = 0;
    for (const f of files) {
      const raw = readFileSync(join(dir, f), 'utf8');
      bytes += raw.length;
      const file = JSON.parse(raw) as PuzzleFile;
      expect(f).toBe(`fam-${familySlug(file.family)}.json`);
      expect(file.puzzles.length).toBeLessThanOrEqual(300);
      const perGroup = new Map<number, number>();
      for (const p of file.puzzles) perGroup.set(p[5], (perGroup.get(p[5]) ?? 0) + 1);
      for (const c of perGroup.values()) expect(c).toBeLessThanOrEqual(60);
      for (const g of file.groups) expect(g[0]).toBe(file.family);
      // every puzzle: the whole solution can be played through, ending solved
      unpackPuzzles(file).forEach((p) => {
        total++;
        const run = new PuzzleRun(p);
        run.start();
        let last = '';
        for (let k = 1; k < p.moves.length && !run.finished; k += 2) last = run.answer(p.moves[k]!).kind;
        expect(last, p.id).toBe('solved');
        expect(run.failed).toBe(false);
      });
    }
    expect(bytes).toBeLessThan(8 * 1024 * 1024);
    expect(total).toBeGreaterThan(5000);
  });
});
