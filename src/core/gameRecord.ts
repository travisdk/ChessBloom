/**
 * Saved games against the computer ("Mine partier"): the pure rules for filtering, sorting and reading them.
 * Storage lives in data/repositories.ts; nothing here touches the database.
 */
import type { Color } from './types';

export type SavedResult = '1-0' | '0-1' | '1/2-1/2' | '*';
export type GameStatus = 'ongoing' | 'finished';
/** 'free' is a game played freely; 'opening' ("Spil åbningen") is reserved for that training form. */
export type GameType = 'free' | 'opening';
export type UserOutcome = 'win' | 'loss' | 'draw';

/** What the user got out of a game, seen from the user's side. Undefined while the game is not finished. */
export function userOutcome(color: Color, result: SavedResult): UserOutcome | undefined {
  if (result === '*') return undefined;
  if (result === '1/2-1/2') return 'draw';
  const whiteWon = result === '1-0';
  return (color === 'white') === whiteWon ? 'win' : 'loss';
}

/** The fields the list filters and sorts on. */
export interface GameListFields {
  id: number;
  playedAt: number;
  level: number;
  color: Color;
  result: SavedResult;
  status: GameStatus;
  gameType: GameType;
  opening: string;
}

export interface GameFilter {
  status: 'all' | GameStatus;
  outcome: 'all' | UserOutcome;
  color: 'all' | Color;
  level: 'all' | number;
  gameType: 'all' | GameType;
  /** Free text, matched against the opening name (case and accents ignored). */
  text: string;
}

export const NO_FILTER: GameFilter = { status: 'all', outcome: 'all', color: 'all', level: 'all', gameType: 'all', text: '' };

const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();

export function matchesFilter(g: GameListFields, f: GameFilter): boolean {
  if (f.status !== 'all' && g.status !== f.status) return false;
  if (f.outcome !== 'all' && userOutcome(g.color, g.result) !== f.outcome) return false;
  if (f.color !== 'all' && g.color !== f.color) return false;
  if (f.level !== 'all' && g.level !== f.level) return false;
  if (f.gameType !== 'all' && g.gameType !== f.gameType) return false;
  const needle = fold(f.text);
  if (needle && !fold(g.opening).includes(needle)) return false;
  return true;
}

export function filterGames<T extends GameListFields>(rows: readonly T[], f: GameFilter): T[] {
  return rows.filter((g) => matchesFilter(g, f));
}

/** Newest first by default; ties are broken by id so the order is stable. */
export function sortGames<T extends { playedAt: number; id: number }>(rows: readonly T[], dir: 'newest' | 'oldest' = 'newest'): T[] {
  const sign = dir === 'newest' ? -1 : 1;
  return [...rows].sort((a, b) => sign * (a.playedAt - b.playedAt) || sign * (a.id - b.id));
}

/** The levels that occur among the games, lowest first (for the level filter). */
export function levelsIn(rows: readonly Pick<GameListFields, 'level'>[]): number[] {
  return [...new Set(rows.map((r) => r.level))].sort((a, b) => a - b);
}

/** A file name for an exported game, from the day it was started and its id. */
export function pgnFileName(g: { playedAt: number; id: number }): string {
  const d = new Date(g.playedAt);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `chessbloom-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${g.id}.pgn`;
}

/** Counts the moves of a game's UCI list (what a saved game stores as its moves). */
export const pliesOf = (ucis: readonly string[]) => ucis.length;

/** Parses the stored UCI list; anything that is not a list of strings counts as no moves. */
export function parseUcis(raw: string): string[] {
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) && v.every((x) => typeof x === 'string') ? v : [];
  } catch {
    return [];
  }
}
