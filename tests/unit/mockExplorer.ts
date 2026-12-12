import { ExplorerClient } from '../../src/core/explorer';
import type { ExplorerFetcher } from '../../src/core/explorer';
import type { Engine } from '../../src/core/engine';
import { positionFromFen } from '../../src/core/chessutil';
import type { ExplorerQuery } from '../../src/core/lichess';
import { playSanNode } from '../../src/core/repertoireBuilder';
import { epd } from './mockEngine';
import { makeUci } from 'chessops/util';

export const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

/** FEN after playing SAN moves (space separated) from the start position. */
export function fenAfter(path: string): string {
  let fen = START;
  for (const san of path.split(' ').filter(Boolean)) {
    const mv = playSanNode(fen, san);
    if (!mv) throw new Error(`illegal move ${san} in ${path}`);
    fen = mv.fen;
  }
  return fen;
}

export interface Stat {
  san: string;
  white: number;
  draws: number;
  black: number;
}
/** `[san, games]` shortcut where the games split 40/20/40. */
export const stat = (san: string, games: number, white = 0.4, draws = 0.2): Stat => ({
  san,
  white: Math.round(games * white),
  draws: Math.round(games * draws),
  black: games - Math.round(games * white) - Math.round(games * draws),
});

export interface ExplorerTable {
  masters?: Record<string, Stat[]>;
  /** Players of any rating (used for the opponent's moves and, with strong ratings, for the user's). */
  lichess?: Record<string, Stat[]>;
  /** Games in a position that are not in the listed moves (the long tail). */
  tail?: number;
}

/** The explorer's JSON answer for a query, from a table of positions (keyed by SAN path). */
export function explorerAnswers(table: ExplorerTable): (q: Pick<ExplorerQuery, 'source' | 'fen'>) => string {
  const answers = new Map<string, Stat[]>();
  for (const source of ['masters', 'lichess'] as const) {
    for (const [path, stats] of Object.entries(table[source] ?? {})) answers.set(`${source}|${epd(fenAfter(path))}`, stats);
  }
  return (q) => {
    const stats = answers.get(`${q.source}|${epd(q.fen)}`) ?? [];
    const sum = (k: 'white' | 'draws' | 'black') => stats.reduce((n, s) => n + s[k], 0);
    const moves = stats.map((s) => ({ ...s, uci: playSanNode(q.fen, s.san)!.uci }));
    return JSON.stringify({ white: sum('white') + (stats.length ? (table.tail ?? 0) : 0), draws: sum('draws'), black: sum('black'), moves });
  };
}

export function mockExplorer(table: ExplorerTable) {
  const answer = explorerAnswers(table);
  const requests: ExplorerQuery[] = [];
  const fetcher: ExplorerFetcher = {
    async explorerRaw(q) {
      requests.push(q);
      return answer(q);
    },
  };
  const store = new Map<string, { body: string; fetchedAt: number }>();
  const client = new ExplorerClient(fetcher, { get: async (k) => store.get(k), put: async (k, body, now) => void store.set(k, { body, fetchedAt: now }) }, { delayMs: 0, sleep: async () => undefined });
  return { client, requests };
}

/**
 * An engine that thinks every move is equally good (+20 centipawns), except the moves listed as bad
 * ("path|san" -> -150 for the mover), and plays the first legal move when asked for the best one.
 */
export function flatEngine(bad: string[] = []): Engine & { calls: number } {
  const badKeys = new Set(bad.map((b) => {
    const [path, san] = b.split('|') as [string, string];
    const fen = fenAfter(path);
    return `${epd(fen)}|${playSanNode(fen, san)!.engineUci}`;
  }));
  const self = {
    calls: 0,
    async analyse(fen: string, opts?: { searchMoves?: string[] }) {
      self.calls++;
      const forced = opts?.searchMoves?.[0];
      let move = forced;
      if (!move) {
        const pos = positionFromFen(fen);
        const [from, dests] = [...pos.allDests()].find(([, d]) => d.nonEmpty())!;
        move = makeUci({ from, to: dests.first()! });
      }
      const cp = forced && badKeys.has(`${epd(fen)}|${forced}`) ? -150 : 20;
      return { lines: [{ move, score: { cp }, pv: [move], depth: 10, rank: 1 }] };
    },
    stop() {},
    dispose() {},
  };
  return self;
}
