import type { GamesTab, ImportKind } from '../core/importChoice';
import type { Color } from '../core/types';

export type Route =
  /** `color` filters the opening list to openings that are typically played with that colour. */
  | { name: 'home'; color?: Color }
  | { name: 'repertoire' }
  | { name: 'group'; path: string[] }
  /** `switchColor` opens the "switch side" question straight away (from the colour mark in Learn). */
  | { name: 'opening'; id: number; switchColor?: boolean }
  /** Import. `prefill` opens the repertoire import with that text; `kind` picks the card (repertoire is the default). */
  | { name: 'add'; prefill?: string; kind?: ImportKind }
  | { name: 'learn'; id: number; focusNode?: number }
  /** `free`: go on past today's limit for new moves ("continue anyway"). `practice`: every move, due or not. */
  | { name: 'drill'; ids?: number[]; free?: boolean; practice?: boolean }
  /** Tactics puzzles from an opening: a catalog path with a colour, or one of the user's own openings. */
  | { name: 'tactics'; path?: string[]; color?: Color; openingId?: number }
  /** The guide that builds a repertoire from what is played; path and colour prefill the first step. */
  | { name: 'build'; path?: string[]; color?: Color }
  /** Build on from the end of a line of one of the user's openings (`node` is the end position). */
  | { name: 'extend'; id: number; node: number }
  /** Clean up: positions where the user has more than one move. `id` limits it to one opening. */
  | { name: 'cleanup'; id?: number }
  /**
   * Analysis board. `pgn` or `fen` (with optional `ucis` played from it) set the position; `id` opens a saved analysis;
   * `review` runs the game review for the side the user played.
   */
  | { name: 'analysis'; fen?: string; ucis?: string[]; pgn?: string; id?: number; review?: Color }
  /** Play against the computer; `fen`/`ucis` offer "from this position". */
  | { name: 'play'; fen?: string; ucis?: string[]; openingId?: number; resumeId?: number }
  /** Saved games against the computer. */
  | { name: 'games'; tab?: GamesTab }
  /** One saved game, replayed (the position is shown from the start). */
  | { name: 'game'; id: number }
  /** Master games that reached a position (`fen`), from the masters explorer. */
  | { name: 'masters'; fen: string }
  /** One master game, replayed; the replay starts at `fen` when the game reached it. */
  /** `modelLine`: opened from the model games of a line, so the replay marks where the game left the line (`color` is the user's). */
  | { name: 'masterGame'; id: string; fen?: string; color?: Color; modelLine?: boolean }
  /** One game from the user's own PGN collection, replayed; starts at `fen` when given. */
  | { name: 'libraryGame'; id: number; fen?: string }
  | { name: 'problems' }
  | { name: 'settings' };
