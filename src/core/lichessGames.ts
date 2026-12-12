import type { Catalog } from './catalog';
import type { ImportStore } from './libraryImport';
import { LIBRARY_CHUNK, summarizeGame } from './masters';
import { LichessError } from './lichess';
import type { LichessApi } from './lichess';

/**
 * Keeps a collection with the user's own Lichess games up to date. The games are fetched a span of time at a time, oldest
 * first, and the place reached is saved after every span, so an interrupted download continues where it stopped.
 */

/** Bullet and the variants are left out. */
export const SYNC_PERFS = ['blitz', 'rapid', 'classical', 'correspondence'] as const;
/** The span of time asked for in one request. */
export const SYNC_WINDOW_MS = 90 * 24 * 60 * 60 * 1000;
/** A game is listed by when it started, but only appears once it is over: this much before the last run is asked again. */
export const SYNC_OVERLAP_MS = 24 * 60 * 60 * 1000;
/** Lichess asks clients to wait a full minute after a 429. */
export const SYNC_RATE_WAIT_MS = 60_000;
const SYNC_RATE_TRIES = 3;

/** Where the settings table keeps the state. */
export const LICHESS_SYNC_KEY = 'lichess_sync_state';

export interface LichessSyncState {
  username: string;
  importId: number;
  /** Every game that started before this time (ms) has been asked for. */
  until?: number;
  /** When a sync last ran to the end. */
  lastSyncAt?: number;
}

export interface LichessGameStore extends ImportStore {
  imports(): Promise<{ id: number }[]>;
  knownLichessIds(importId: number, ids: string[]): Promise<Set<string>>;
  addLichessIds(importId: number, ids: string[]): Promise<void>;
}

export interface LichessGame {
  id: string;
  createdAt: number;
  variant: string;
  pgn: string;
}

/** The lines of the answer (one JSON object each). A broken line is left out. */
export function parseGameLines(text: string): LichessGame[] {
  const games: LichessGame[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const g = JSON.parse(line) as Partial<LichessGame>;
      if (typeof g.id === 'string' && typeof g.createdAt === 'number' && typeof g.pgn === 'string') {
        games.push({ id: g.id, createdAt: g.createdAt, variant: g.variant ?? 'standard', pgn: g.pgn.trim() });
      }
    } catch {
      /* a cut-off last line */
    }
  }
  return games;
}

/** The user removed the collection: that means they no longer want it. */
export class SyncCollectionRemoved extends Error {
  constructor() {
    super('The collection of Lichess games was removed');
  }
}

export interface LichessSyncOptions {
  api: Pick<LichessApi, 'userGames' | 'accountCreatedAt'>;
  store: LichessGameStore;
  username: string;
  state: LichessSyncState | undefined;
  saveState(state: LichessSyncState): Promise<void>;
  catalog?: Catalog;
  now?: () => number;
  signal?: { aborted: boolean };
  onProgress?: (added: number) => void;
  wait?: (ms: number) => Promise<void>;
  rateWaitMs?: number;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** One run. Returns the number of new games; when `signal` turns true it stops quietly with what it has saved. */
export async function syncLichessGames(o: LichessSyncOptions): Promise<number> {
  const now = o.now ?? Date.now;
  const wait = o.wait ?? sleep;
  const exists = async (id: number) => (await o.store.imports()).some((i) => i.id === id);

  let state = o.state && o.state.username === o.username && (await exists(o.state.importId)) ? o.state : undefined;
  if (!state) {
    // finished at once: what has been fetched is searchable, and an app closed half way keeps it
    const importId = await o.store.startImport(`Lichess: ${o.username}`, now());
    await o.store.finishImport(importId);
    state = { username: o.username, importId };
    await o.saveState(state);
  }
  const { importId } = state;
  let added = 0;

  async function patiently<T>(ask: () => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await ask();
      } catch (e) {
        if (!(e instanceof LichessError && e.status === 429) || attempt >= SYNC_RATE_TRIES) throw e;
        await wait(o.rateWaitMs ?? SYNC_RATE_WAIT_MS);
      }
    }
  }

  async function fetchSpan(perfs: readonly string[], since?: number, until?: number): Promise<void> {
    const games = parseGameLines(await patiently(() => o.api.userGames(o.username, { perfs, since, until })));
    if (o.signal?.aborted || games.length === 0) return;
    if (!(await exists(importId))) throw new SyncCollectionRemoved();
    // oldest first, so the newest games get the highest numbers and are listed first
    games.sort((a, b) => a.createdAt - b.createdAt);

    const known = await o.store.knownLichessIds(importId, games.map((g) => g.id));
    const fresh = games.filter((g) => !known.has(g.id));
    for (let at = 0; at < fresh.length; at += LIBRARY_CHUNK) {
      const part = fresh.slice(at, at + LIBRARY_CHUNK);
      const rows = [];
      for (const g of part) {
        const s = g.variant === 'standard' ? summarizeGame(g.pgn, o.catalog) : null;
        if (s) rows.push({ pgn: g.pgn, white: s.white, black: s.black, year: s.year, result: s.result, opening: s.opening, eco: s.eco, positions: s.positions });
      }
      if (rows.length) await o.store.addGames(importId, rows);
      await o.store.addLichessIds(importId, part.map((g) => g.id));
      added += rows.length;
      o.onProgress?.(added);
      await sleep(0);
    }
  }

  const before = state.until;
  const end = now();
  let from = before !== undefined ? before - SYNC_OVERLAP_MS : await patiently(() => o.api.accountCreatedAt(o.username));
  while (from <= end && !o.signal?.aborted) {
    const to = Math.min(end, from + SYNC_WINDOW_MS - 1);
    await fetchSpan(SYNC_PERFS, from, to);
    if (o.signal?.aborted) break;
    state = { ...state, until: to };
    await o.saveState(state);
    from = to + 1;
  }
  // a correspondence game can end months after it started, so all of those are looked at again
  if (before !== undefined && !o.signal?.aborted) await fetchSpan(['correspondence']);
  if (!o.signal?.aborted) await o.saveState({ ...state, lastSyncAt: now() });
  return added;
}
