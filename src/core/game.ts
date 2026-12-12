import { ChildNode, defaultGame, makePgn } from 'chessops/pgn';
import type { PgnNodeData } from 'chessops/pgn';
import { playUci } from './engine';
import { START_FEN, positionFromFen, turnOf } from './chessutil';
import type { Color } from './types';

export type GameResult = '1-0' | '0-1' | '1/2-1/2';
export type EndReason = 'checkmate' | 'stalemate' | 'resigned' | 'agreed' | 'insufficient' | 'fifty' | 'repetition' | 'timeout';

export interface GameMove {
  san: string;
  uci: string;
  /** Position after the move. */
  fen: string;
  by: Color;
  /** The user asked for a hint in the position before this move. */
  hinted?: boolean;
}

export interface GameEnd {
  result: GameResult;
  reason: EndReason;
  /** Who won; absent for a draw. */
  winner?: Color;
}

export interface GameState {
  startFen: string;
  moves: GameMove[];
  end?: GameEnd;
}

export function newGame(startFen: string = START_FEN): GameState {
  return { startFen, moves: [] };
}

export const currentFen = (g: GameState) => g.moves.at(-1)?.fen ?? g.startFen;
export const sideToMove = (g: GameState): Color => turnOf(currentFen(g));
const epd = (fen: string) => fen.split(' ').slice(0, 4).join(' ');

const win = (winner: Color, reason: EndReason): GameEnd => ({ result: winner === 'white' ? '1-0' : '0-1', reason, winner });
const draw = (reason: EndReason): GameEnd => ({ result: '1/2-1/2', reason });

/** How the game stands after a move: mate, stalemate, dead position, fifty moves, or the same position a third time. */
export function detectEnd(g: Pick<GameState, 'startFen' | 'moves'>): GameEnd | undefined {
  const fen = currentFen(g as GameState);
  const pos = positionFromFen(fen);
  const out = pos.outcome();
  if (pos.isCheckmate()) return win(out?.winner ?? (turnOf(fen) === 'white' ? 'black' : 'white'), 'checkmate');
  if (pos.isStalemate()) return draw('stalemate');
  if (pos.isInsufficientMaterial()) return draw('insufficient');
  if (Number(fen.split(' ')[4] ?? 0) >= 100) return draw('fifty');
  const seen = epd(fen);
  const count = [g.startFen, ...g.moves.map((m) => m.fen)].filter((f) => epd(f) === seen).length;
  if (count >= 3) return draw('repetition');
  return undefined;
}

/** Play a move (UCI). Returns undefined when the game is over or the move is not legal. */
export function playMove(g: GameState, uci: string, opts: { hinted?: boolean } = {}): GameState | undefined {
  if (g.end) return undefined;
  const p = playUci(currentFen(g), uci);
  if (!p) return undefined;
  const move: GameMove = { san: p.san, uci: p.uci, fen: p.fen, by: sideToMove(g), ...(opts.hinted ? { hinted: true } : {}) };
  const next: GameState = { ...g, moves: [...g.moves, move] };
  const end = detectEnd(next);
  return end ? { ...next, end } : next;
}

/** Take back moves (never past the start). Used by "Undo move", which takes back the user's move and the answer. */
export function takeBack(g: GameState, plies: number): GameState {
  if (g.end) return g;
  return { ...g, moves: g.moves.slice(0, Math.max(0, g.moves.length - plies)) };
}

export const resign = (g: GameState, who: Color): GameState => (g.end ? g : { ...g, end: win(who === 'white' ? 'black' : 'white', 'resigned') });
export const agreeDraw = (g: GameState): GameState => (g.end ? g : { ...g, end: draw('agreed') });

/** A player's time ran out: a loss, unless the other side cannot mate with what is left (then a draw). */
export function timeout(g: GameState, who: Color): GameState {
  if (g.end) return g;
  const pos = positionFromFen(currentFen(g));
  const other: Color = who === 'white' ? 'black' : 'white';
  return { ...g, end: pos.hasInsufficientMaterial(other) ? draw('timeout') : win(other, 'timeout') };
}

// ---------------------------------------------------------------- clock

export interface ClockSetting {
  minutes: number;
  incrementSeconds: number;
}

/** The clocks offered; no clock is the default. */
export const CLOCKS: readonly ClockSetting[] = [
  { minutes: 5, incrementSeconds: 3 },
  { minutes: 10, incrementSeconds: 5 },
  { minutes: 15, incrementSeconds: 10 },
];

export const clockLabel = (c: ClockSetting) => `${c.minutes}+${c.incrementSeconds}`;
export const clockStartMs = (c: ClockSetting) => c.minutes * 60_000;
/** Time left after making a move: the increment is added. */
export const afterMoveMs = (left: number, c: ClockSetting) => left + c.incrementSeconds * 1000;
export function formatClock(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

// ---------------------------------------------------------------- PGN

export interface GameInfo {
  white: string;
  black: string;
  date?: Date;
  event?: string;
  /** Opening name, when known. */
  opening?: string;
}

/** The game as PGN, with players, date, result and (when not the usual start) the starting position. */
export function gamePgn(g: GameState, info: GameInfo): string {
  const game = defaultGame<PgnNodeData>();
  const d = info.date ?? new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  game.headers = new Map(
    Object.entries({
      Event: info.event ?? 'ChessBloom game',
      Date: `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())}`,
      White: info.white,
      Black: info.black,
      Result: g.end?.result ?? '*',
    }),
  );
  if (info.opening) game.headers.set('Opening', info.opening);
  if (g.startFen !== START_FEN) {
    game.headers.set('SetUp', '1');
    game.headers.set('FEN', g.startFen);
  }
  let node = game.moves;
  for (const m of g.moves) {
    // a move played after asking for a hint is marked in the game
    const child = new ChildNode<PgnNodeData>({ san: m.san, ...(m.hinted ? { comments: ['hint used'] } : {}) } as PgnNodeData);
    node.children.push(child);
    node = child;
  }
  return makePgn(game).trim();
}
