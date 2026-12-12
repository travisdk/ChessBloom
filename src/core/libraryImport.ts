import type { Catalog } from './catalog';
import { LIBRARY_CHUNK, summarizeGame } from './masters';

/** What the import needs from storage. */
export interface ImportStore {
  startImport(name: string, now: number): Promise<number>;
  addGames(importId: number, games: { pgn: string; white: string; black: string; year?: number; result: string; opening: string; eco: string; positions: string[] }[]): Promise<void>;
  finishImport(importId: number): Promise<void>;
  removeImport(importId: number): Promise<void>;
}

export class ImportCancelled extends Error {
  constructor() {
    super('Cancelled');
  }
}

export interface ImportProgress {
  /** Games read so far (readable or not). The file is read in parts, so the total is not known in advance. */
  done: number;
  /** How much of the source has been read, 0 to 1, when its size is known. */
  fraction?: number;
}

export interface ImportOptions {
  now?: () => number;
  /** A pause between steps, so the page can draw. */
  yieldFn?: () => Promise<void>;
  onProgress?: (p: ImportProgress) => void;
  /** The size of the source in characters or bytes, when it is known (a file): the progress then says how far it has come. */
  totalSize?: number;
  /** With the opening catalog every game gets its opening and ECO code from its moves. */
  catalog?: Catalog;
  /** Checked between steps; when it turns true the import is removed completely and `ImportCancelled` is thrown. */
  signal?: { aborted: boolean };
}

/** Where an import spent its time (milliseconds): reading and splitting the file, reading the games, writing them. */
export interface ImportTimings {
  readMs: number;
  parseMs: number;
  writeMs: number;
}

export interface ImportReport {
  importId: number;
  imported: number;
  skipped: number;
  timings: ImportTimings;
}

const nextTick = () => new Promise<void>((r) => setTimeout(r, 0));
const GAME_START = /(^|\n)\[Event\s/g;
/** The longest text that can begin a game start ('\\n[Event ') when it is split between two parts. */
const GAME_START_LENGTH = 8;

/** Text in, one PGN game at a time. Chunks may break anywhere; a game is given only when the next one has started. */
export async function* pgnGames(source: AsyncIterable<string> | string): AsyncGenerator<string> {
  const chunks: AsyncIterable<string> = typeof source === 'string' ? (async function* () { yield source; })() : source;
  let buf = '';
  for await (const chunk of chunks) {
    buf += chunk;
    // every line that starts a game; all but the last one are complete games
    const starts: number[] = [];
    GAME_START.lastIndex = 0;
    for (let m = GAME_START.exec(buf); m; m = GAME_START.exec(buf)) starts.push(m.index + m[1]!.length);
    for (let i = 0; i + 1 < starts.length; i++) {
      const game = buf.slice(starts[i], starts[i + 1]).trim();
      if (game) yield game;
    }
    // keep the unfinished game; with no game start yet, only the end that could still be the start of one
    if (starts.length > 0) buf = buf.slice(starts[starts.length - 1]!);
    else buf = buf.slice(-GAME_START_LENGTH);
  }
  const rest = buf.trim();
  if (rest && /^\[Event\s/.test(rest)) yield rest;
}

/**
 * Import the games of one PGN source in steps. Only finished imports are ever searched: when the import is cancelled
 * or fails half way, everything it wrote is removed again.
 */
export async function importPgnFile(store: ImportStore, name: string, source: AsyncIterable<string> | string, opts: ImportOptions = {}): Promise<ImportReport> {
  const now = opts.now ?? Date.now;
  const yieldFn = opts.yieldFn ?? nextTick;
  const importId = await store.startImport(name, now());
  let imported = 0;
  let skipped = 0;
  let read = 0;
  let consumed = 0;
  const timings: ImportTimings = { readMs: 0, parseMs: 0, writeMs: 0 };
  const clock = () => performance.now();
  try {
    let batch: string[] = [];
    const flush = async () => {
      const rows = [];
      const t0 = clock();
      for (const pgn of batch) {
        const s = summarizeGame(pgn, opts.catalog);
        if (s) rows.push({ pgn, white: s.white, black: s.black, year: s.year, result: s.result, opening: s.opening, eco: s.eco, positions: s.positions });
        else skipped++;
      }
      batch = [];
      const t1 = clock();
      timings.parseMs += t1 - t0;
      if (rows.length) await store.addGames(importId, rows);
      timings.writeMs += clock() - t1;
      imported += rows.length;
      opts.onProgress?.({ done: read, fraction: opts.totalSize ? Math.min(0.99, consumed / opts.totalSize) : undefined });
      await yieldFn();
    };
    const games = pgnGames(source);
    for (;;) {
      const t = clock();
      const next = await games.next();
      timings.readMs += clock() - t;
      if (next.done) break;
      if (opts.signal?.aborted) throw new ImportCancelled();
      batch.push(next.value);
      consumed += next.value.length + 1;
      read++;
      if (batch.length >= LIBRARY_CHUNK) await flush();
    }
    if (batch.length) await flush();
    if (opts.signal?.aborted) throw new ImportCancelled();
    // a file with no readable game keeps no collection at all
    if (imported === 0) {
      await store.removeImport(importId);
      return { importId, imported, skipped, timings };
    }
    await store.finishImport(importId);
    return { importId, imported, skipped, timings };
  } catch (e) {
    await store.removeImport(importId);
    throw e;
  }
}

export interface ImportEstimate {
  /** Games per second so far, rounded to something readable. */
  perSecond: number;
  /** Seconds that are probably left; only given when the size of the source is known and enough has been read. */
  secondsLeft?: number;
}

/**
 * A rate and a time left for an import that is under way. Nothing is guessed before there is enough to go on: at least
 * two seconds and 200 games for the rate, and 5 % of the source for the time left.
 */
export function importEstimate(done: number, elapsedMs: number, fraction?: number): ImportEstimate | undefined {
  if (elapsedMs < 2000 || done < 200) return undefined;
  const rate = done / (elapsedMs / 1000);
  const perSecond = rate >= 100 ? Math.round(rate / 10) * 10 : Math.max(1, Math.round(rate));
  const secondsLeft = fraction !== undefined && fraction >= 0.05 && fraction < 1 ? Math.ceil((elapsedMs / 1000) * ((1 - fraction) / fraction)) : undefined;
  return { perSecond, secondsLeft };
}

/** A time left in words that are easy to take in: seconds in steps of 5 up to a minute and a half, then whole minutes. */
export function timeLeft(seconds: number): { unit: 'seconds' | 'minutes'; n: number } {
  if (seconds < 90) return { unit: 'seconds', n: Math.max(5, Math.ceil(seconds / 5) * 5) };
  return { unit: 'minutes', n: Math.ceil(seconds / 60) };
}

/** The finished imports that carry the same name (case and surrounding spaces aside): importing again would double the games. */
export function sameNameImports<T extends { name: string }>(imports: readonly T[], name: string): T[] {
  const key = name.trim().toLowerCase();
  return imports.filter((i) => i.name.trim().toLowerCase() === key);
}

/** The bytes of a file are read this many at a time. */
export const READ_CHUNK_BYTES = 1 << 20;

/** A gzip-packed file was chosen, but this browser cannot unpack it. */
export class PackedNotSupported extends Error {
  constructor() {
    super('gzip is not supported here');
  }
}

/** The bytes of a blob in slices, so a big file is never in memory as a whole. Works wherever Blob.slice does. */
async function* byteChunks(file: Blob): AsyncGenerator<Uint8Array> {
  for (let at = 0; at < file.size; at += READ_CHUNK_BYTES) {
    yield new Uint8Array(await file.slice(at, at + READ_CHUNK_BYTES).arrayBuffer());
  }
}

/** The same bytes, unpacked. Needs DecompressionStream; without it the caller gets `PackedNotSupported`. */
async function* unpacked(chunks: AsyncGenerator<Uint8Array>): AsyncGenerator<Uint8Array> {
  if (typeof DecompressionStream === 'undefined' || typeof ReadableStream === 'undefined') throw new PackedNotSupported();
  const source = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = await chunks.next();
      if (next.done) controller.close();
      else controller.enqueue(next.value);
    },
  });
  const reader = source.pipeThrough(new DecompressionStream('gzip') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>).getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    yield value;
  }
}

/**
 * Read a file in parts as text, using only Blob.slice, arrayBuffer and TextDecoder (with `stream: true`, so a character
 * cut between two parts stays whole): this works in every browser, WebKitGTK included. A gzip-packed file (`.pgn.gz`)
 * is unpacked on the way when the browser can do that, otherwise `PackedNotSupported` is thrown.
 */
export async function* readPgnParts(file: Blob): AsyncGenerator<string> {
  const head = new Uint8Array(await file.slice(0, 2).arrayBuffer());
  const packed = head[0] === 0x1f && head[1] === 0x8b;
  const decoder = new TextDecoder('utf-8');
  const bytes = packed ? unpacked(byteChunks(file)) : byteChunks(file);
  for await (const chunk of bytes) {
    const text = decoder.decode(chunk, { stream: true });
    if (text) yield text;
  }
  const rest = decoder.decode();
  if (rest) yield rest;
}

/** What the ECO backfill needs from the store. */
export interface EcoBackfillStore {
  /** Games of finished imports without an ECO code, after `afterId`, in id order. */
  gamesWithoutEco(afterId: number, limit: number): Promise<{ id: number; pgn: string }[]>;
  setEco(rows: { id: number; eco: string; opening: string }[]): Promise<void>;
}

/** Remembers that the backfill has run over every game once. */
export const ECO_BACKFILL_KEY = 'library_eco_backfilled';

/** Games per step of the backfill. */
export const ECO_BACKFILL_CHUNK = 200;

/**
 * Collections imported before ECO codes existed get theirs from their moves, a little at a time in the background.
 * One pass over the games, by id, so a game the catalog does not know is not tried again and again.
 */
export async function backfillEco(store: EcoBackfillStore, catalog: Catalog, opts: { yieldFn?: () => Promise<void>; signal?: { aborted: boolean } } = {}): Promise<number> {
  const yieldFn = opts.yieldFn ?? nextTick;
  let after = 0;
  let done = 0;
  for (;;) {
    if (opts.signal?.aborted) return done;
    const games = await store.gamesWithoutEco(after, ECO_BACKFILL_CHUNK);
    if (games.length === 0) return done;
    after = games[games.length - 1]!.id;
    const rows: { id: number; eco: string; opening: string }[] = [];
    for (const g of games) {
      const s = summarizeGame(g.pgn, catalog);
      if (s?.eco) rows.push({ id: g.id, eco: s.eco, opening: s.opening });
    }
    if (rows.length) await store.setEco(rows);
    done += games.length;
    await yieldFn();
  }
}
