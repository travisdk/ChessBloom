/**
 * Calibration of the play levels: lets levels play short games against each other with the real (WebAssembly)
 * Stockfish and writes a small table to docs/calibration.md, so one can see that a higher level generally wins
 * over a lower one. Not part of the ordinary tests (it takes minutes).
 *
 *   pnpm calibrate                       # 6 games per pair, 100 plies, 7 worker processes
 *   pnpm calibrate -- --games 2 --plies 60 --workers 4 --out /tmp/cal.md
 *
 * Pairs: every level against the next one and against the one two steps up. Colours alternate. The first moves are
 * drawn from a short list of sound openings so that the games differ. A game that is not over after `plies`
 * is decided by a full-strength look at the position (a lead of two pawns or more wins, otherwise a draw).
 */
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { UciEngine } from '../src/core/engine.ts';
import type { Engine } from '../src/core/engine.ts';
import { currentFen, newGame, playMove, sideToMove } from '../src/core/game.ts';
import type { GameState } from '../src/core/game.ts';
import { LEVELS, levelParams, pickMove, searchOptions } from '../src/core/strength.ts';
import { realStockfishTransport } from '../tests/unit/engineHelpers.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name: string, d: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1]! : d;
};

const FIRST_WHITE = ['e2e4', 'd2d4', 'c2c4', 'g1f3'];
const ANSWER: Record<string, string[]> = { e2e4: ['e7e5', 'c7c5', 'e7e6', 'c7c6'], d2d4: ['d7d5', 'g8f6'], c2c4: ['e7e5', 'g8f6'], g1f3: ['d7d5', 'g8f6'] };
const ADJUDICATE_CP = 200;

interface Job {
  low: number;
  high: number;
  game: number;
}
interface Outcome extends Job {
  /** Score of the higher level: 1 win, 0.5 draw, 0 loss. */
  score: number;
  plies: number;
  how: string;
}

async function playOne(engine: Engine, job: Job, maxPlies: number): Promise<Outcome> {
  const highWhite = job.game % 2 === 0;
  const white = levelParams(highWhite ? job.high : job.low);
  const black = levelParams(highWhite ? job.low : job.high);
  let g: GameState = newGame();
  const first = FIRST_WHITE[Math.floor(Math.random() * FIRST_WHITE.length)]!;
  const reply = ANSWER[first]![Math.floor(Math.random() * ANSWER[first]!.length)]!;
  g = playMove(playMove(g, first)!, reply)!;
  while (!g.end && g.moves.length < maxPlies) {
    const level = sideToMove(g) === 'white' ? white : black;
    const a = await engine.analyse(currentFen(g), searchOptions(level));
    const m = pickMove(a.lines, level);
    const next = m ? playMove(g, m.move) : undefined;
    if (!next) break;
    g = next;
  }
  let whiteScore: number;
  let how: string;
  if (g.end) {
    whiteScore = g.end.result === '1-0' ? 1 : g.end.result === '0-1' ? 0 : 0.5;
    how = g.end.reason;
  } else {
    const a = await engine.analyse(currentFen(g), { depth: 12 });
    const s = a.lines[0]?.score;
    const cp = s?.mate !== undefined ? (s.mate > 0 ? 9999 : -9999) : (s?.cp ?? 0);
    const white_cp = sideToMove(g) === 'white' ? cp : -cp;
    whiteScore = white_cp >= ADJUDICATE_CP ? 1 : white_cp <= -ADJUDICATE_CP ? 0 : 0.5;
    how = 'adjudicated';
  }
  return { ...job, score: highWhite ? whiteScore : 1 - whiteScore, plies: g.moves.length, how };
}

async function worker() {
  const jobs = JSON.parse(arg('jobs', '[]')) as Job[];
  const maxPlies = Number(arg('plies', '100'));
  const engine = new UciEngine(realStockfishTransport());
  for (const job of jobs) console.log(JSON.stringify(await playOne(engine, job, maxPlies)));
  engine.dispose();
}

async function main() {
  const games = Number(arg('games', '6'));
  const plies = Number(arg('plies', '100'));
  const workers = Number(arg('workers', '7'));
  const out = arg('out', join(ROOT, 'docs/calibration.md'));
  const elos = LEVELS.map((l) => l.elo);
  const jobs: Job[] = [];
  for (let i = 0; i < elos.length; i++) for (const step of [1, 2]) if (elos[i + step] !== undefined) for (let g = 0; g < games; g++) jobs.push({ low: elos[i]!, high: elos[i + step]!, game: g });
  // the slow (strong) games are spread over the workers
  const shares: Job[][] = Array.from({ length: workers }, () => []);
  jobs.forEach((j, i) => shares[i % workers]!.push(j));
  const results: Outcome[] = [];
  const started = Date.now();
  await Promise.all(
    shares.map(
      (share) =>
        new Promise<void>((resolve, reject) => {
          const child = spawn(process.execPath, [...process.execArgv, process.argv[1]!, '--worker', '--jobs', JSON.stringify(share), '--plies', String(plies)], { cwd: ROOT, stdio: ['ignore', 'pipe', 'inherit'] });
          let buf = '';
          child.stdout.on('data', (d: Buffer) => {
            buf += d.toString();
            for (let nl = buf.indexOf('\n'); nl >= 0; nl = buf.indexOf('\n')) {
              const line = buf.slice(0, nl);
              buf = buf.slice(nl + 1);
              if (line.startsWith('{')) {
                results.push(JSON.parse(line) as Outcome);
                process.stderr.write(`\r${results.length}/${jobs.length} games`);
              }
            }
          });
          child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`worker exited with ${code}`))));
        }),
    ),
  );
  process.stderr.write('\n');
  writeFileSync(out, report(results, games, plies, (Date.now() - started) / 1000));
  console.log(`written ${out}`);
}

function report(results: Outcome[], games: number, plies: number, seconds: number): string {
  const pairs = new Map<string, Outcome[]>();
  for (const r of results) pairs.set(`${r.low}-${r.high}`, [...(pairs.get(`${r.low}-${r.high}`) ?? []), r]);
  const rows = [...pairs.entries()]
    .sort(([a], [b]) => Number(a.split('-')[0]) - Number(b.split('-')[0]) || Number(a.split('-')[1]) - Number(b.split('-')[1]))
    .map(([k, rs]) => {
      const [low, high] = k.split('-');
      const w = rs.filter((r) => r.score === 1).length;
      const d = rs.filter((r) => r.score === 0.5).length;
      const l = rs.filter((r) => r.score === 0).length;
      const pct = Math.round((100 * rs.reduce((a, r) => a + r.score, 0)) / rs.length);
      return `| ${low} | ${high} | ${rs.length} | ${w} | ${d} | ${l} | ${pct} % |`;
    });
  const total = (elo: number) => {
    let s = 0;
    let n = 0;
    for (const r of results) {
      if (r.high === elo) {
        s += r.score;
        n++;
      } else if (r.low === elo) {
        s += 1 - r.score;
        n++;
      }
    }
    return n ? Math.round((100 * s) / n) : 0;
  };
  const wins = results.filter((r) => r.score === 1).length;
  const losses = results.filter((r) => r.score === 0).length;
  return `# Calibration of the play levels

Made with \`pnpm calibrate\` (the real Stockfish 19 lite, WebAssembly, in Node). Every level played ${games} games against the next level
and against the level two steps up; colours alternate, the first two moves are drawn from a short list of sound openings, and a game
that is not over after ${plies} plies is decided by a full-strength look (a lead of ${ADJUDICATE_CP / 100} pawns or more wins, otherwise a draw).
The run took ${Math.round(seconds)} seconds.

| Lower level | Higher level | Games | Higher wins | Draws | Lower wins | Score of the higher level |
|---|---|---|---|---|---|---|
${rows.join('\n')}

Across all pairs the higher level won ${wins} games and lost ${losses} of ${results.length}.

Score of each level against all the levels it met (the share of the points):

| Level | Score |
|---|---|
${LEVELS.map((l) => `| ${l.elo} | ${total(l.elo)} % |`).join('\n')}
`;
}

if (process.argv.includes('--worker')) void worker();
else void main();
