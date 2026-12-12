/**
 * Master games: the games that reached a position in top-level play, and the user's own PGN collections.
 * Pure code here; the network and storage live in the client (lichess.ts, explorer.ts) and in repositories.ts.
 */
import type { Catalog } from './catalog';
import { headerEco, openingOfLine } from './eco';
import type { ExplorerQuery, MasterGameRef } from './lichess';
import { positionKey } from './explorer';
import { mainLine, parseViewGame } from './gameViewer';
import type { ViewGame } from './gameViewer';

/** How many master games the list shows (the explorer's maximum). */
export const MASTER_LIST_SIZE = 15;
/** Positions of an imported game are indexed up to this many half-moves, to keep the index small. */
export const LIBRARY_INDEX_PLY = 40;
/** Games read per step of an import; between steps the page gets a moment to draw. Each step is a few big writes. */
export const LIBRARY_CHUNK = 250;

export const mastersQuery = (fen: string): ExplorerQuery => ({ source: 'masters', fen, moves: 0, topGames: MASTER_LIST_SIZE });

/** Index of the node to start the replay at: the first position with the same placement, side and castling. */
export function startNodeFor(game: ViewGame, fen: string): number {
  const key = positionKey(fen);
  const i = game.nodes.findIndex((n) => positionKey(n.fen) === key);
  return i < 0 ? 0 : i;
}

/** Split a file with many games into one PGN text per game. Games start with an [Event tag line. */
export function splitPgnGames(text: string): string[] {
  return text
    .split(/(?=^\[Event\s)/m)
    .map((g) => g.trim())
    .filter((g) => g.length > 0);
}

export interface GameSummary {
  white: string;
  black: string;
  whiteRating?: number;
  blackRating?: number;
  year?: number;
  result: string;
  opening: string;
  /** The ECO code of the opening: found from the moves when there is a catalog, else the one in the header (or empty). */
  eco: string;
  /** Position keys (placement, side, castling, en passant) for the first moves, for the library index. */
  positions: string[];
}

const yearOf = (date: string | undefined): number | undefined => {
  const y = Number((date ?? '').slice(0, 4));
  return Number.isInteger(y) && y > 0 ? y : undefined;
};
const ratingOf = (v: string | undefined): number | undefined => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : undefined;
};

/** Moves written on the main line of a PGN text, counted from the text itself (not from the reader). */
export function mainLineMoves(pgn: string): number {
  let s = pgn.replace(/^\[.*\]$/gm, '').replace(/\{[^}]*\}/g, '');
  let prev: string;
  do {
    prev = s;
    s = s.replace(/\([^()]*\)/g, '');
  } while (s !== prev);
  return s
    .split(/\s+/)
    .map((tok) => tok.replace(/^\d+\.+/, ''))
    .filter((tok) => tok !== '' && !/^\$\d+$/.test(tok) && !/^(1-0|0-1|1\/2-1\/2|\*)$/.test(tok)).length;
}

/** Headers and indexed positions of one PGN game. Undefined when the game cannot be read. */
export function summarizeGame(pgn: string, catalog?: Catalog): GameSummary | undefined {
  const game = parseViewGame(pgn);
  if (!game) return undefined;
  // a move the reader cannot play would silently end the game early: such a game is left out, not half kept
  if (mainLine(game).length !== mainLineMoves(pgn)) return undefined;
  const h = game.headers;
  const positions = new Set<string>();
  for (const n of game.nodes) {
    if (n.ply > LIBRARY_INDEX_PLY) break;
    positions.add(positionKey(n.fen));
  }
  // the opening is found from the moves, so every game has one whatever its file says; the header is the fallback
  const line = catalog ? mainLine(game).filter((id) => game.nodes[id]!.ply <= LIBRARY_INDEX_PLY).map((id) => game.nodes[id]!.fen) : [];
  const known = catalog ? openingOfLine(catalog, line) : undefined;
  return {
    white: h.White || '?',
    black: h.Black || '?',
    whiteRating: ratingOf(h.WhiteElo),
    blackRating: ratingOf(h.BlackElo),
    year: yearOf(h.Date),
    result: h.Result || '*',
    opening: h.Opening || known?.name || '',
    eco: known?.eco ?? headerEco(h.ECO),
    positions: [...positions],
  };
}

/** The result a master game shows, from the explorer's winner field. */
export function resultOf(ref: Pick<MasterGameRef, 'winner'>): string {
  return ref.winner === 'white' ? '1-0' : ref.winner === 'black' ? '0-1' : '½-½';
}

/** Player names as "Surname, First"; the explorer gives them that way already. */
export const playerLine = (ref: MasterGameRef) => `${ref.white} (${ref.whiteRating ?? '–'}) – ${ref.black} (${ref.blackRating ?? '–'})`;

/** Master games are asked for only by a signed-in user; everyone else sees a short explanation and a sign-in button. */
export const mastersNeedLogin = (phase: string) => phase !== 'in';

/**
 * The PGN of a master game: a saved one is read from storage (no network at all); otherwise it is fetched once.
 * Undefined when there is neither.
 */
export async function loadMasterPgn(
  saved: { get(id: string): Promise<{ pgn: string } | undefined> },
  fetch: { gamePgn(id: string): Promise<string> },
  id: string,
): Promise<{ pgn: string; starred: boolean }> {
  const s = await saved.get(id);
  if (s) return { pgn: s.pgn, starred: true };
  return { pgn: await fetch.gamePgn(id), starred: false };
}
