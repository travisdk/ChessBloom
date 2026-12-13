import type { MoveNotation } from '../core/figurines';
import { ecoQuery } from '../core/eco';
import { DEFAULT_NEW_PER_DAY, DEFAULT_RETENTION, PROBLEM_FAIL_COUNT, studyUrlBase } from './constants';
import { INDEXER_MAX_STUDY_ATTEMPTS } from '../core/config';
import type { SqlDriver, SqlValue } from './driver';
import type { ChapterRow, IndexStore, StudyRow } from '../core/indexer';
import type { DrillCard, DrillOpening, ReviewRecord } from '../core/drill';
import { endOfLocalDay, newCardState, reviewCard, startOfLocalDay } from '../core/srs';
import { TACTICS_PER_DAY_DEFAULT, TACTICS_START_LEVEL } from '../core/puzzle';
import type { Puzzle } from '../core/puzzleData';
import type { CardState } from '../core/srs';
import type { Color, MoveNodeData, MoveSource, OpeningTree, Shape } from '../core/types';
import { normalizeChoices, positionKey } from '../core/repertoireChoice';
import { parseUcis } from '../core/gameRecord';
import type { GameStatus, GameType, SavedResult } from '../core/gameRecord';
import { LEARN_PASSES_DEFAULT } from '../core/learnFlow';
import type { Passes } from '../core/learnFlow';
import type { ModelGamesResult, ModelGamesStore } from '../core/modelGames';
import type { GamesTab } from '../core/importChoice';

// ---------------------------------------------------------------- settings

export interface Settings {
  newPerDay: number;
  retention: number;
  sound: boolean;
  language: 'en' | 'da';
  boardTheme: 'brown' | 'green' | 'blue' | 'grey';
  pieceSet: 'classic' | 'bold';
  /** How the piece letters in move notation are shown (see core/figurines.ts). */
  moveNotation: MoveNotation;
  indexCurated: boolean;
  /** Most tactics puzzles that "Train now" adds in a day. */
  tacticsPerDay: number;
  /** The user's tactics level (rating), adjusted after each new puzzle. */
  tacticsLevel: number;
  /** Show the evaluation bar next to the board in Learn mode. */
  showEvalBar: boolean;
  /** The player's level, as one of the presets of the repertoire builder. */
  playerLevel: 'beginner' | 'club' | 'strong' | 'expert';
  /** How thorough built and extended repertoires are (the share of opponents' replies covered). */
  buildCoverage: 'light' | 'normal' | 'thorough';
  /** The user has chosen a level and thoroughness once (asked the first time a repertoire is extended). */
  levelChosen: boolean;
  /** Rounds per line in Learn: 1 (with the arrow), 2 (the second from memory) or 3 (the third from the start). */
  learnPasses: Passes;
  /** The tab of the Games screen the user looked at last. */
  gamesTab: GamesTab;
  /** The collections (by id) the user has left out of the searches. A collection not listed here is searched. */
  excludedCollections: number[];
  /** Keep a collection of the user's own Lichess games up to date. 'ask': not asked yet. */
  lichessSync: 'ask' | 'on' | 'off';
}

export const DEFAULT_SETTINGS: Settings = {
  newPerDay: DEFAULT_NEW_PER_DAY,
  retention: DEFAULT_RETENTION,
  sound: true,
  language: 'en',
  boardTheme: 'green',
  pieceSet: 'classic',
  moveNotation: 'letters',
  indexCurated: true,
  tacticsPerDay: TACTICS_PER_DAY_DEFAULT,
  tacticsLevel: TACTICS_START_LEVEL,
  showEvalBar: false,
  playerLevel: 'club',
  buildCoverage: 'normal',
  levelChosen: false,
  learnPasses: LEARN_PASSES_DEFAULT,
  gamesTab: 'mine',
  excludedCollections: [],
  lichessSync: 'ask',
};

export class SettingsRepo {
  constructor(private db: SqlDriver) {}
  async load(): Promise<Settings> {
    const rows = await this.db.select<{ key: string; value: string }>(`SELECT key, value FROM settings`);
    const out: Record<string, unknown> = { ...DEFAULT_SETTINGS };
    for (const r of rows) {
      if (!(r.key in DEFAULT_SETTINGS)) continue; // raw/legacy keys (secret fallback, old token) are not settings
      try {
        out[r.key] = JSON.parse(r.value);
      } catch {
        /* keep default */
      }
    }
    // 'symbols' replaced the older 'outline' and 'filled' choices
    if (out.moveNotation !== 'letters') out.moveNotation = 'symbols';
    return out as unknown as Settings;
  }
  async set<K extends keyof Settings>(key: K, value: Settings[K]): Promise<void> {
    await this.setRaw(key, value);
  }
  /** Untyped key/value access to the same table (login metadata, secret fallback, legacy values). */
  async getRaw(key: string): Promise<unknown> {
    const r = (await this.db.select<{ value: string }>(`SELECT value FROM settings WHERE key = ?`, [key]))[0];
    if (!r) return undefined;
    try {
      return JSON.parse(r.value);
    } catch {
      return undefined;
    }
  }
  async setRaw(key: string, value: unknown): Promise<void> {
    await this.db.execute(
      `INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      [key, JSON.stringify(value)],
    );
  }
  async deleteRaw(key: string): Promise<void> {
    await this.db.execute(`DELETE FROM settings WHERE key = ?`, [key]);
  }
}

// ---------------------------------------------------------------- helpers

/** A card that counts: its move is trained (not set aside, nor below a set-aside move). */
const TRAINED_CARD = `EXISTS (SELECT 1 FROM move_node m WHERE m.user_opening_id = c.user_opening_id AND m.idx = c.node_idx AND m.trained = 1)`;

/** Role columns of a node: `main` is the chosen move (0 = set aside); `trained` follows it; no question is open. */
function roleValues(n: MoveNodeData): SqlValue[] {
  const chosen = n.main === false ? 0 : 1;
  return [chosen, chosen, 1];
}

async function insertRows(db: SqlDriver, table: string, cols: string[], rows: SqlValue[][], chunk = 40): Promise<void> {
  for (let i = 0; i < rows.length; i += chunk) {
    const part = rows.slice(i, i + chunk);
    const ph = `(${cols.map(() => '?').join(',')})`;
    await db.execute(`INSERT OR REPLACE INTO ${table} (${cols.join(',')}) VALUES ${part.map(() => ph).join(',')}`, part.flat());
  }
}

// ---------------------------------------------------------------- studies (index)

export interface StoredChapter extends ChapterRow {
  studyTitle: string;
  author: string;
  sourceUrl: string;
}

export class StudyRepo implements IndexStore {
  constructor(private db: SqlDriver) {}

  async getStudy(id: string): Promise<StudyRow | undefined> {
    const r = (await this.db.select<StudyDb>(`SELECT * FROM study WHERE id = ?`, [id]))[0];
    return r ? toStudyRow(r) : undefined;
  }

  async putStudy(row: StudyRow): Promise<void> {
    await this.db.execute(
      `INSERT INTO study (id, title, author, source_url, updated_at, last_modified, state, chapter_count, attempts)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET title = excluded.title, author = excluded.author, updated_at = excluded.updated_at,
         last_modified = excluded.last_modified, state = excluded.state, chapter_count = excluded.chapter_count,
         attempts = excluded.attempts`,
      [row.id, row.title, row.author, `${studyUrlBase}/${row.id}`, row.updatedAt, row.lastModified, row.state, row.chapterCount, row.attempts],
    );
  }

  async pendingStudies(author?: string): Promise<StudyRow[]> {
    const rows = await this.db.select<StudyDb>(
      `SELECT * FROM study WHERE (state = 'pending' OR (state = 'failed' AND attempts < ?))
         ${author === undefined ? '' : 'AND author = ? COLLATE NOCASE'} ORDER BY updated_at DESC`,
      author === undefined ? [INDEXER_MAX_STUDY_ATTEMPTS] : [INDEXER_MAX_STUDY_ATTEMPTS, author],
    );
    return rows.map(toStudyRow);
  }

  async replaceChapters(studyId: string, chapters: ChapterRow[]): Promise<void> {
    await this.db.execute(`DELETE FROM study_chapter WHERE study_id = ?`, [studyId]);
    await insertRows(
      this.db,
      'study_chapter',
      ['id', 'study_id', 'chapter_id', 'name', 'eco', 'opening', 'orientation', 'pgn', 'matched_opening_id', 'match_via', 'plies'],
      chapters.map((c) => [c.id, c.studyId, c.chapterId, c.name, c.eco, c.opening, c.orientation, c.pgn, c.matchedOpeningId, c.matchVia, c.plies]),
      10,
    );
  }

  async getAuthorListedAt(author: string): Promise<number | null> {
    const r = await this.db.select<{ listed_at: number | null }>(`SELECT listed_at FROM followed_author WHERE username = ? COLLATE NOCASE`, [author]);
    return r[0]?.listed_at ?? null;
  }

  async setAuthorListedAt(author: string, at: number): Promise<void> {
    await this.db.execute(`UPDATE followed_author SET listed_at = ? WHERE username = ? COLLATE NOCASE`, [at, author]);
  }

  /** Chapters whose matched catalog opening is one of the given ids (a catalog group). */
  async chaptersForOpenings(openingIds: string[], limit = 60): Promise<StoredChapter[]> {
    if (openingIds.length === 0) return [];
    const out: StoredChapter[] = [];
    for (let i = 0; i < openingIds.length; i += 500) {
      const ids = openingIds.slice(i, i + 500);
      const rows = await this.db.select<ChapterDb & StudyDb>(
        `SELECT c.*, s.title AS study_title, s.author AS author, s.source_url AS source_url, s.updated_at AS updated_at
         FROM study_chapter c JOIN study s ON s.id = c.study_id
         WHERE c.matched_opening_id IN (${ids.map(() => '?').join(',')})
         ORDER BY s.updated_at DESC LIMIT ?`,
        [...ids, limit],
      );
      out.push(...rows.map(toStoredChapter));
    }
    return out.slice(0, limit);
  }

  async getChapter(id: string): Promise<StoredChapter | undefined> {
    const rows = await this.db.select<ChapterDb & StudyDb>(
      `SELECT c.*, s.title AS study_title, s.author AS author, s.source_url AS source_url
       FROM study_chapter c JOIN study s ON s.id = c.study_id WHERE c.id = ?`,
      [id],
    );
    return rows[0] ? toStoredChapter(rows[0]) : undefined;
  }

  async chaptersOfStudy(studyId: string): Promise<ChapterRow[]> {
    const rows = await this.db.select<ChapterDb>(`SELECT * FROM study_chapter WHERE study_id = ? ORDER BY rowid`, [studyId]);
    return rows.map(toChapterRow);
  }

  /** `pending` = still to do; failed studies count as done here (they are retried quietly on later runs). */
  async progress(): Promise<{ ready: number; pending: number; failed: number; total: number }> {
    const r = await this.db.select<{ ready: number | null; pending: number | null; failed: number | null; total: number }>(
      `SELECT SUM(CASE WHEN state = 'ready' THEN 1 ELSE 0 END) AS ready,
              SUM(CASE WHEN state = 'pending' THEN 1 ELSE 0 END) AS pending,
              SUM(CASE WHEN state = 'failed' THEN 1 ELSE 0 END) AS failed,
              COUNT(*) AS total FROM study`,
    );
    return { ready: r[0]?.ready ?? 0, pending: r[0]?.pending ?? 0, failed: r[0]?.failed ?? 0, total: r[0]?.total ?? 0 };
  }

  async authorStudyCount(author: string): Promise<number> {
    const r = await this.db.select<{ n: number }>(`SELECT COUNT(*) AS n FROM study WHERE author = ? COLLATE NOCASE AND state = 'ready'`, [author]);
    return r[0]?.n ?? 0;
  }

  async removeAuthorStudies(author: string): Promise<void> {
    await this.db.execute(`DELETE FROM study_chapter WHERE study_id IN (SELECT id FROM study WHERE author = ? COLLATE NOCASE)`, [author]);
    await this.db.execute(`DELETE FROM study WHERE author = ? COLLATE NOCASE`, [author]);
  }
}

interface StudyDb {
  id: string;
  title: string;
  author: string;
  source_url: string;
  updated_at: number;
  last_modified: string | null;
  state: string;
  chapter_count: number;
  attempts: number;
}
interface ChapterDb {
  id: string;
  study_id: string;
  chapter_id: string;
  name: string;
  eco: string | null;
  opening: string | null;
  orientation: string | null;
  pgn: string;
  matched_opening_id: string | null;
  match_via: string;
  plies: number;
  study_title?: string;
}
const toStudyRow = (r: StudyDb): StudyRow => ({
  id: r.id,
  author: r.author,
  title: r.title,
  updatedAt: r.updated_at,
  lastModified: r.last_modified,
  state: r.state as StudyRow['state'],
  chapterCount: r.chapter_count,
  attempts: r.attempts ?? 0,
});
const toChapterRow = (r: ChapterDb): ChapterRow => ({
  id: r.id,
  studyId: r.study_id,
  chapterId: r.chapter_id,
  name: r.name,
  eco: r.eco,
  opening: r.opening,
  orientation: (r.orientation as ChapterRow['orientation']) ?? null,
  pgn: r.pgn,
  matchedOpeningId: r.matched_opening_id,
  matchVia: r.match_via as ChapterRow['matchVia'],
  plies: r.plies,
});
const toStoredChapter = (r: ChapterDb & Partial<StudyDb>): StoredChapter => ({
  ...toChapterRow(r),
  studyTitle: r.study_title ?? '',
  author: r.author ?? '',
  sourceUrl: r.source_url ? `${r.source_url}/${r.chapter_id}` : '',
});

// ---------------------------------------------------------------- authors

export interface AuthorRow {
  username: string;
  origin: 'curated' | 'user';
  reason: string;
  enabled: boolean;
}

export class AuthorRepo {
  constructor(private db: SqlDriver) {}

  async list(): Promise<AuthorRow[]> {
    const rows = await this.db.select<{ username: string; origin: string; reason: string; enabled: number }>(
      `SELECT username, origin, reason, enabled FROM followed_author ORDER BY origin DESC, username COLLATE NOCASE`,
    );
    return rows.map((r) => ({ username: r.username, origin: r.origin as AuthorRow['origin'], reason: r.reason, enabled: r.enabled === 1 }));
  }

  /** Sync the curated list into the table without touching user follows or enabled flags. */
  async syncCurated(authors: { username: string; reason: string }[], now: number): Promise<void> {
    const names = authors.map((a) => a.username.toLowerCase());
    for (const a of authors) {
      await this.db.execute(
        `INSERT INTO followed_author (username, origin, reason, enabled, added_at) VALUES (?, 'curated', ?, 1, ?)
         ON CONFLICT(username) DO UPDATE SET reason = excluded.reason WHERE origin = 'curated'`,
        [a.username, a.reason, now],
      );
    }
    // Authors that left the curated list are no longer curated
    const existing = await this.db.select<{ username: string }>(`SELECT username FROM followed_author WHERE origin = 'curated'`);
    for (const e of existing) {
      if (!names.includes(e.username.toLowerCase())) await this.db.execute(`DELETE FROM followed_author WHERE username = ?`, [e.username]);
    }
  }

  async follow(username: string, now: number): Promise<void> {
    await this.db.execute(
      `INSERT INTO followed_author (username, origin, reason, enabled, added_at) VALUES (?, 'user', '', 1, ?)
       ON CONFLICT(username) DO UPDATE SET enabled = 1`,
      [username, now],
    );
  }

  async isFollowed(username: string): Promise<boolean> {
    const r = await this.db.select(`SELECT 1 FROM followed_author WHERE username = ? COLLATE NOCASE AND enabled = 1`, [username]);
    return r.length > 0;
  }

  async setEnabled(username: string, enabled: boolean): Promise<void> {
    await this.db.execute(`UPDATE followed_author SET enabled = ? WHERE username = ?`, [enabled ? 1 : 0, username]);
  }

  async remove(username: string): Promise<void> {
    await this.db.execute(`DELETE FROM followed_author WHERE username = ? AND origin = 'user'`, [username]);
  }

  async enabledUsernames(includeCurated: boolean): Promise<string[]> {
    const rows = await this.db.select<{ username: string }>(
      `SELECT username FROM followed_author WHERE enabled = 1 ${includeCurated ? '' : `AND origin = 'user'`} ORDER BY origin DESC`,
    );
    return rows.map((r) => r.username);
  }
}

// ---------------------------------------------------------------- user openings, nodes, cards

export interface UserOpeningInput {
  name: string;
  color: Color;
  catalogOpeningId?: string | null;
  sourceKind: 'study' | 'chapter' | 'pgn' | 'built';
  sourceStudyId?: string | null;
  sourceChapterId?: string | null;
  sourceUrl?: string | null;
  author?: string | null;
  /** JSON with the choices a built repertoire was made with. */
  buildOpts?: string | null;
}

export interface UserOpeningRow extends Required<Omit<UserOpeningInput, 'catalogOpeningId' | 'sourceStudyId' | 'sourceChapterId' | 'sourceUrl' | 'author'>> {
  id: number;
  catalogOpeningId: string | null;
  sourceStudyId: string | null;
  sourceChapterId: string | null;
  sourceUrl: string | null;
  author: string | null;
  startFen: string;
  createdAt: number;
  buildOpts: string | null;
}

export interface OpeningStats {
  id: number;
  totalMoves: number;
  learned: number;
  memorised: number;
  dueToday: number;
  newCards: number;
}

export class OpeningRepo {
  constructor(private db: SqlDriver) {}

  async create(input: UserOpeningInput, tree: OpeningTree, now: number): Promise<number> {
    const res = await this.db.execute(
      `INSERT INTO user_opening (name, color, catalog_opening_id, source_kind, source_study_id, source_chapter_id, source_url, author, start_fen, created_at, build_opts)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        input.name,
        input.color,
        input.catalogOpeningId ?? null,
        input.sourceKind,
        input.sourceStudyId ?? null,
        input.sourceChapterId ?? null,
        input.sourceUrl ?? null,
        input.author ?? null,
        tree.startFen,
        now,
        input.buildOpts ?? null,
      ],
    );
    const id = res.lastInsertId!;
    await this.saveTree(id, tree);
    return id;
  }

  /** Replace an opening's tree (used when the user re-imports an updated study). */
  async saveTree(id: number, tree: OpeningTree): Promise<void> {
    // The choices the user has made are kept where the new tree has the same position; the rest is decided below
    const kept = new Map(
      (await this.db.select<{ fen_before: string; uci: string }>(`SELECT fen_before, uci FROM move_node WHERE user_opening_id = ? AND is_user_move = 1 AND main = 1`, [id])).map(
        (r) => [positionKey(r.fen_before), r.uci] as const,
      ),
    );
    await this.db.execute(`DELETE FROM move_node WHERE user_opening_id = ?`, [id]);
    // a move that already says whether it is chosen keeps that; a move without a role takes the kept choice
    const nodes = tree.nodes.map((n) => {
      const chosen = n.isUserMove && n.parent !== null && n.main === undefined ? kept.get(positionKey(n.fenBefore)) : undefined;
      return chosen === undefined ? n : { ...n, main: n.uci === chosen };
    });
    await insertRows(
      this.db,
      'move_node',
      ['user_opening_id', 'idx', 'parent_idx', 'ply', 'san', 'uci', 'fen_before', 'fen', 'comment', 'shapes', 'is_user_move', 'source', 'main', 'trained', 'decided'],
      nodes.map((n) => [id, n.id, n.parent, n.ply, n.san, n.uci, n.fenBefore, n.fen, n.comment, JSON.stringify(n.shapes), n.isUserMove ? 1 : 0, n.source ?? null, ...roleValues(n)]),
    );
    const fresh = nodes.filter((n) => n.isUserMove && n.parent !== null && n.main === undefined);
    await this.markNewAlternatives(id, fresh.map((n) => n.id));
    await this.syncTrained(id);
  }

  async list(): Promise<UserOpeningRow[]> {
    const rows = await this.db.select<Record<string, SqlValue>>(`SELECT * FROM user_opening ORDER BY created_at DESC, id DESC`);
    return rows.map(toOpeningRow);
  }

  async get(id: number): Promise<UserOpeningRow | undefined> {
    const rows = await this.db.select<Record<string, SqlValue>>(`SELECT * FROM user_opening WHERE id = ?`, [id]);
    return rows[0] ? toOpeningRow(rows[0]) : undefined;
  }

  async findBySource(kind: string, studyId: string | null, chapterId: string | null, color: Color): Promise<UserOpeningRow | undefined> {
    const rows = await this.db.select<Record<string, SqlValue>>(
      `SELECT * FROM user_opening WHERE source_kind = ? AND source_study_id IS ? AND source_chapter_id IS ? AND color = ?`,
      [kind, studyId, chapterId, color],
    );
    return rows[0] ? toOpeningRow(rows[0]) : undefined;
  }

  async getTree(id: number, color: Color): Promise<OpeningTree | undefined> {
    const op = await this.get(id);
    if (!op) return undefined;
    const rows = await this.db.select<Record<string, SqlValue>>(`SELECT * FROM move_node WHERE user_opening_id = ? ORDER BY idx`, [id]);
    const nodes: MoveNodeData[] = rows.map((r) => ({
      id: r.idx as number,
      parent: (r.parent_idx as number | null) ?? null,
      ply: r.ply as number,
      san: r.san as string,
      uci: r.uci as string,
      fenBefore: r.fen_before as string,
      fen: r.fen as string,
      comment: r.comment as string,
      shapes: JSON.parse(r.shapes as string) as Shape[],
      isUserMove: r.is_user_move === 1,
      children: [],
      ...(r.source ? { source: r.source as MoveSource } : {}),
      main: r.main === 1,
      trained: r.trained === 1,
      decided: r.decided === 1,
    }));
    for (const n of nodes) if (n.parent !== null) nodes[n.parent]?.children.push(n.id);
    // one chosen move per position, even where older data has more (repaired here, saved with the next choice)
    return normalizeChoices({ color, startFen: op.startFen, nodes }).tree;
  }

  async remove(id: number): Promise<void> {
    for (const t of ['move_node', 'review_card', 'review_log', 'learned_line', 'opening_stop', 'opening_coverage']) {
      await this.db.execute(`DELETE FROM ${t} WHERE user_opening_id = ?`, [id]);
    }
    await this.db.execute(`DELETE FROM user_opening WHERE id = ?`, [id]);
  }

  /**
   * Play the other side of an opening: the other player's moves become the ones that are drilled.
   * Progress for the opening starts over. Refused when the same source already exists in that colour.
   */
  async switchColor(id: number, color: Color): Promise<'ok' | 'duplicate' | 'missing'> {
    const row = await this.get(id);
    if (!row) return 'missing';
    if (row.color === color) return 'ok';
    const twin = await this.findBySource(row.sourceKind, row.sourceStudyId, row.sourceChapterId, color);
    if (twin && twin.id !== id) return 'duplicate';
    const mine = color === 'white' ? 'w' : 'b';
    await this.db.execute(`UPDATE move_node SET is_user_move = CASE WHEN idx > 0 AND substr(fen_before, instr(fen_before, ' ') + 1, 1) = ? THEN 1 ELSE 0 END WHERE user_opening_id = ?`, [mine, id]);
    for (const t of ['review_card', 'review_log', 'learned_line']) {
      await this.db.execute(`DELETE FROM ${t} WHERE user_opening_id = ?`, [id]);
    }
    const swapped = row.name.replace(/ · (White|Black)$/, color === 'white' ? ' · White' : ' · Black');
    await this.db.execute(`UPDATE user_opening SET color = ?, name = ? WHERE id = ?`, [color, swapped, id]);
    return 'ok';
  }

  /**
   * Add nodes to the end of a tree (new branches). Ids must continue the tree's numbering, and parents must
   * already exist or come earlier in the list.
   */
  async appendNodes(id: number, nodes: MoveNodeData[]): Promise<void> {
    await this.db.execute(`DELETE FROM opening_coverage WHERE user_opening_id = ?`, [id]); // the tree changed
    await insertRows(
      this.db,
      'move_node',
      ['user_opening_id', 'idx', 'parent_idx', 'ply', 'san', 'uci', 'fen_before', 'fen', 'comment', 'shapes', 'is_user_move', 'source', 'main', 'trained', 'decided'],
      nodes.map((n) => [id, n.id, n.parent, n.ply, n.san, n.uci, n.fenBefore, n.fen, n.comment, JSON.stringify(n.shapes), n.isUserMove ? 1 : 0, n.source ?? null, ...roleValues(n)]),
    );
    await this.markNewAlternatives(id, nodes.filter((n) => n.isUserMove && n.decided === undefined).map((n) => n.id));
    await this.syncTrained(id);
  }

  /**
   * Give the new user moves of an opening their roles. Where a position already has a chosen move, the new ones are
   * set aside (unless they are that same move). Otherwise the first new move (in the tree) is chosen, the others are
   * set aside. Nothing is asked of the user.
   */
  async markNewAlternatives(id: number, idxs: number[]): Promise<void> {
    if (idxs.length === 0) return;
    const rows = await this.db.select<{ idx: number; fen_before: string; uci: string; main: number }>(
      `SELECT idx, fen_before, uci, main FROM move_node WHERE user_opening_id = ? AND is_user_move = 1`,
      [id],
    );
    const fresh = new Set(idxs);
    const groups = new Map<string, typeof rows>();
    for (const r of rows) {
      const k = positionKey(r.fen_before);
      groups.set(k, [...(groups.get(k) ?? []), r]);
    }
    for (const g of groups.values()) {
      if (!g.some((r) => fresh.has(r.idx))) continue;
      const settled = g.find((r) => !fresh.has(r.idx) && r.main === 1);
      const firstNew = g.filter((r) => fresh.has(r.idx)).sort((a, b) => a.idx - b.idx)[0]!;
      const chosenUci = settled?.uci ?? firstNew.uci;
      for (const r of g) {
        if (!fresh.has(r.idx)) continue;
        const main = r.uci === chosenUci ? 1 : 0;
        await this.db.execute(`UPDATE move_node SET main = ?, trained = ?, decided = 1 WHERE user_opening_id = ? AND idx = ?`, [main, main, id, r.idx]);
      }
    }
  }

  /**
   * Save the chosen move of one or more positions. Set-aside moves stay in the tree; `trained` follows `main`.
   * Returns nothing: callers reload the tree.
   */
  async setChosen(id: number, changes: { idx: number; main: boolean }[]): Promise<void> {
    for (const c of changes) {
      await this.db.execute(`UPDATE move_node SET main = ?, decided = 1 WHERE user_opening_id = ? AND idx = ?`, [c.main ? 1 : 0, id, c.idx]);
    }
    await this.syncTrained(id);
  }

  /**
   * `trained` of every move follows the tree: a user move is trained unless it is set aside or hangs below a move
   * that is (the same rule as trainableNodeIds in core).
   */
  async syncTrained(id: number): Promise<void> {
    const rows = await this.db.select<{ idx: number; parent_idx: number | null; is_user_move: number; main: number; trained: number }>(
      `SELECT idx, parent_idx, is_user_move, main, trained FROM move_node WHERE user_opening_id = ?`,
      [id],
    );
    const byIdx = new Map(rows.map((r) => [r.idx, r]));
    const children = new Map<number, number[]>();
    for (const r of rows) if (r.parent_idx !== null) children.set(r.parent_idx, [...(children.get(r.parent_idx) ?? []), r.idx]);
    const want = new Set<number>();
    const stack = rows.filter((r) => r.parent_idx === null).map((r) => r.idx);
    for (const i of stack) want.add(i);
    while (stack.length > 0) {
      const p = stack.pop()!;
      for (const c of children.get(p) ?? []) {
        const row = byIdx.get(c)!;
        if (row.is_user_move === 1 && row.main === 0) continue; // set aside: nothing below it is trained
        want.add(c);
        stack.push(c);
      }
    }
    for (const r of rows) {
      const t = want.has(r.idx) && (r.is_user_move === 0 || r.main !== 0) ? 1 : 0;
      if (r.trained !== t) await this.db.execute(`UPDATE move_node SET trained = ? WHERE user_opening_id = ? AND idx = ?`, [t, id, r.idx]);
    }
  }

  /**
   * Replace a tree with a changed one whose node ids were renumbered. `idMap` says where each surviving old
   * node went (old id -> new id); cards, review history and learned lines follow, those of removed nodes go.
   */
  async rewrite(id: number, tree: OpeningTree, idMap: Map<number, number>): Promise<void> {
    await this.db.execute(`DELETE FROM opening_coverage WHERE user_opening_id = ?`, [id]); // the tree changed
    const OFFSET = 1_000_000;
    const tables: [string, string][] = [
      ['review_card', 'node_idx'],
      ['review_log', 'node_idx'],
      ['learned_line', 'leaf_idx'],
    ];
    for (const [t, col] of tables) {
      await this.db.execute(`UPDATE ${t} SET ${col} = ${col} + ${OFFSET} WHERE user_opening_id = ?`, [id]);
      for (const [from, to] of idMap) await this.db.execute(`UPDATE ${t} SET ${col} = ? WHERE user_opening_id = ? AND ${col} = ?`, [to, id, from + OFFSET]);
      await this.db.execute(`DELETE FROM ${t} WHERE user_opening_id = ? AND ${col} >= ?`, [id, OFFSET]);
    }
    await this.saveTree(id, tree);
  }

  /**
   * Use another move of the user's in a position: the old move, everything that followed it and its cards are
   * removed, and the new move takes its place (ids are renumbered; other cards keep their progress).
   * Returns the id of the new move, or undefined when the node is not one of the user's moves.
   */
  async replaceUserMove(id: number, nodeId: number, move: { san: string; uci: string; fen: string }): Promise<number | undefined> {
    const op = await this.get(id);
    const tree = op ? await this.getTree(id, op.color) : undefined;
    const old = tree?.nodes[nodeId];
    if (!tree || !old || !old.isUserMove || old.parent === null) return undefined;
    const drop = new Set<number>();
    const mark = (i: number) => {
      drop.add(i);
      tree.nodes[i]!.children.forEach(mark);
    };
    mark(nodeId);
    const idMap = new Map<number, number>();
    const nodes: MoveNodeData[] = [];
    for (const n of tree.nodes) {
      if (drop.has(n.id)) continue;
      idMap.set(n.id, nodes.length);
      nodes.push({ ...n, id: nodes.length, parent: n.parent === null ? null : idMap.get(n.parent)!, children: [] });
    }
    const newId = nodes.length;
    nodes.push({
      id: newId,
      parent: idMap.get(old.parent)!,
      ply: old.ply,
      san: move.san,
      uci: move.uci,
      fenBefore: old.fenBefore,
      fen: move.fen,
      comment: '',
      shapes: [],
      isUserMove: true,
      children: [],
      source: 'user',
      main: true, // the user's own choice in this position
    });
    for (const n of nodes) if (n.parent !== null) nodes[n.parent]!.children.push(n.id);
    await this.rewrite(id, { ...tree, nodes }, idMap);
    return newId;
  }

  async rename(id: number, name: string): Promise<void> {
    await this.db.execute(`UPDATE user_opening SET name = ? WHERE id = ?`, [name, id]);
  }

  async stats(now: number): Promise<Map<number, OpeningStats>> {
    const eod = endOfLocalDay(now);
    const rows = await this.db.select<{ id: number; total: number; learned: number; memorised: number; due: number; fresh: number }>(
      `SELECT o.id AS id,
         (SELECT COUNT(*) FROM move_node m WHERE m.user_opening_id = o.id AND m.is_user_move = 1 AND m.trained = 1) AS total,
         (SELECT COUNT(*) FROM review_card c WHERE c.user_opening_id = o.id AND ${TRAINED_CARD}) AS learned,
         (SELECT COUNT(*) FROM review_card c WHERE c.user_opening_id = o.id AND c.state = 2 AND c.scheduled_days >= 7 AND ${TRAINED_CARD}) AS memorised,
         (SELECT COUNT(*) FROM review_card c WHERE c.user_opening_id = o.id AND c.reps > 0 AND c.due <= ? AND ${TRAINED_CARD}) AS due,
         (SELECT COUNT(*) FROM review_card c WHERE c.user_opening_id = o.id AND c.reps = 0 AND ${TRAINED_CARD}) AS fresh
       FROM user_opening o`,
      [eod],
    );
    return new Map(
      rows.map((r) => [r.id, { id: r.id, totalMoves: r.total, learned: r.learned, memorised: r.memorised, dueToday: r.due, newCards: r.fresh }]),
    );
  }

  async markLineLearned(openingId: number, leafIdx: number, now: number): Promise<void> {
    await this.db.execute(`INSERT OR IGNORE INTO learned_line (user_opening_id, leaf_idx, learned_at) VALUES (?, ?, ?)`, [openingId, leafIdx, now]);
  }

  async learnedLines(openingId: number): Promise<Set<number>> {
    const rows = await this.db.select<{ leaf_idx: number }>(`SELECT leaf_idx FROM learned_line WHERE user_opening_id = ?`, [openingId]);
    return new Set(rows.map((r) => r.leaf_idx));
  }
}

function toOpeningRow(r: Record<string, SqlValue>): UserOpeningRow {
  return {
    id: r.id as number,
    name: r.name as string,
    color: r.color as Color,
    catalogOpeningId: (r.catalog_opening_id as string | null) ?? null,
    sourceKind: r.source_kind as UserOpeningRow['sourceKind'],
    sourceStudyId: (r.source_study_id as string | null) ?? null,
    sourceChapterId: (r.source_chapter_id as string | null) ?? null,
    sourceUrl: (r.source_url as string | null) ?? null,
    author: (r.author as string | null) ?? null,
    startFen: r.start_fen as string,
    createdAt: r.created_at as number,
    buildOpts: (r.build_opts as string | null) ?? null,
  };
}

export class CardRepo {
  constructor(private db: SqlDriver) {}

  /** Create fresh cards for these user-move nodes (existing cards stay untouched). */
  async ensureCards(openingId: number, nodeIdxs0: number[], now: number): Promise<number> {
    // only moves the user trains get cards; accepted-only moves are answered without a card
    const untrained = new Set((await this.db.select<{ idx: number }>(`SELECT idx FROM move_node WHERE user_opening_id = ? AND trained = 0`, [openingId])).map((r) => r.idx));
    const nodeIdxs = nodeIdxs0.filter((i) => !untrained.has(i));
    const before = await this.db.select<{ n: number }>(`SELECT COUNT(*) AS n FROM review_card WHERE user_opening_id = ?`, [openingId]);
    const s = newCardState(now);
    for (let i = 0; i < nodeIdxs.length; i += 40) {
      const part = nodeIdxs.slice(i, i + 40);
      await this.db.execute(
        `INSERT OR IGNORE INTO review_card (user_opening_id, node_idx, due, stability, difficulty, scheduled_days, learning_steps, reps, lapses, state, last_review, fails, created_at)
         VALUES ${part.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, ?)').join(',')}`,
        part.flatMap((idx) => [openingId, idx, s.due, s.stability, s.difficulty, s.scheduledDays, s.learningSteps, s.reps, s.lapses, s.state, now]),
      );
    }
    const after = await this.db.select<{ n: number }>(`SELECT COUNT(*) AS n FROM review_card WHERE user_opening_id = ?`, [openingId]);
    return (after[0]?.n ?? 0) - (before[0]?.n ?? 0);
  }

  async loadAll(openings: { id: number; name: string; color: Color }[], trees: Map<number, OpeningTree>): Promise<DrillOpening[]> {
    // only cards of trained moves: a move set aside, or below one, is never asked (see trained in move_node)
    const rows = await this.db.select<Record<string, number | null>>(`SELECT c.* FROM review_card c WHERE ${TRAINED_CARD}`);
    const byOpening = new Map<number, Map<number, DrillCard>>();
    for (const r of rows) {
      const oid = r.user_opening_id as number;
      let m = byOpening.get(oid);
      if (!m) byOpening.set(oid, (m = new Map()));
      m.set(r.node_idx as number, {
        nodeId: r.node_idx as number,
        fails: r.fails as number,
        state: rowToState(r),
      });
    }
    const out: DrillOpening[] = [];
    for (const o of openings) {
      const tree = trees.get(o.id);
      if (tree) out.push({ id: o.id, name: o.name, color: o.color, tree, cards: byOpening.get(o.id) ?? new Map() });
    }
    return out;
  }

  async saveReview(rec: ReviewRecord): Promise<void> {
    const a = rec.after;
    await this.db.execute(
      `UPDATE review_card SET due = ?, stability = ?, difficulty = ?, scheduled_days = ?, learning_steps = ?, reps = ?, lapses = ?, state = ?, last_review = ?, fails = ?
       WHERE user_opening_id = ? AND node_idx = ?`,
      [a.due, a.stability, a.difficulty, a.scheduledDays, a.learningSteps, a.reps, a.lapses, a.state, a.lastReview, rec.fails, rec.openingId, rec.nodeId],
    );
    const l = rec.log;
    await this.db.execute(
      `INSERT INTO review_log (user_opening_id, node_idx, rating, state_before, due, stability, difficulty, scheduled_days, reviewed_at, duration_ms, wrong_attempts, hint_used, was_new)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [rec.openingId, rec.nodeId, l.rating, l.stateBefore, l.due, l.stability, l.difficulty, l.scheduledDays, l.reviewedAt, rec.durationMs, rec.wrongAttempts, rec.hintUsed ? 1 : 0, rec.wasNew ? 1 : 0],
    );
  }

  async newStartedToday(now: number): Promise<number> {
    const r = await this.db.select<{ n: number }>(`SELECT COUNT(*) AS n FROM review_log WHERE was_new = 1 AND reviewed_at >= ?`, [startOfLocalDay(now)]);
    return r[0]?.n ?? 0;
  }

  async reviewedToday(now: number): Promise<number> {
    const r = await this.db.select<{ n: number }>(`SELECT COUNT(*) AS n FROM review_log WHERE reviewed_at >= ?`, [startOfLocalDay(now)]);
    return r[0]?.n ?? 0;
  }

  async problemCount(): Promise<number> {
    const r = await this.db.select<{ n: number }>(`SELECT COUNT(*) AS n FROM review_card c WHERE c.fails >= ? AND ${TRAINED_CARD}`, [PROBLEM_FAIL_COUNT]);
    return r[0]?.n ?? 0;
  }

  /** Reset a card so it is practised again soon (used after the user re-learns a problem move). */
  /** Make these cards come up in Drill now (created if they do not exist): the user went wrong in a game. */
  async makeDueNow(openingId: number, nodeIdxs: number[], now: number): Promise<void> {
    await this.ensureCards(openingId, nodeIdxs, now);
    for (const idx of nodeIdxs) {
      await this.db.execute(`UPDATE review_card SET due = MIN(due, ?) WHERE user_opening_id = ? AND node_idx = ?`, [now, openingId, idx]);
    }
  }

  async resetFails(openingId: number, nodeIdx: number): Promise<void> {
    await this.db.execute(`UPDATE review_card SET fails = 0 WHERE user_opening_id = ? AND node_idx = ?`, [openingId, nodeIdx]);
  }
}

function rowToState(r: Record<string, number | null>): CardState {
  return {
    due: r.due as number,
    stability: r.stability as number,
    difficulty: r.difficulty as number,
    scheduledDays: r.scheduled_days as number,
    learningSteps: r.learning_steps as number,
    reps: r.reps as number,
    lapses: r.lapses as number,
    state: r.state as number,
    lastReview: (r.last_review as number | null) ?? null,
  };
}

// ---------------------------------------------------------------- tactics puzzles

/** A failed puzzle kept as a repetition card. */
export interface PuzzleCardRow {
  puzzle: Puzzle;
  color: Color;
  fails: number;
  state: CardState;
}

export class PuzzleRepo {
  constructor(private db: SqlDriver) {}

  /** Puzzles that must not be offered as new: solved cleanly, or already a repetition card. */
  async knownIds(): Promise<Set<string>> {
    const a = await this.db.select<{ id: string }>(`SELECT puzzle_id AS id FROM puzzle_solved UNION SELECT puzzle_id AS id FROM puzzle_card`);
    return new Set(a.map((r) => r.id));
  }

  /** A puzzle shown for the first time. Solved without a mistake: gone for good. Otherwise it becomes a card due tomorrow. */
  async recordNew(puzzle: Puzzle, color: Color, solvedClean: boolean, now: number, retention: number): Promise<void> {
    await this.db.execute(`INSERT INTO puzzle_log (puzzle_id, correct, kind, at) VALUES (?, ?, 'new', ?)`, [puzzle.id, solvedClean ? 1 : 0, now]);
    if (solvedClean) {
      await this.db.execute(`INSERT OR IGNORE INTO puzzle_solved (puzzle_id, solved_at) VALUES (?, ?)`, [puzzle.id, now]);
      return;
    }
    const { card } = reviewCard(newCardState(now), 'again', now, retention);
    await this.db.execute(
      `INSERT OR REPLACE INTO puzzle_card (puzzle_id, fen, moves, rating, game, opening, color, due, stability, difficulty, scheduled_days, learning_steps, reps, lapses, state, last_review, fails, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      [puzzle.id, puzzle.fen, puzzle.moves.join(' '), puzzle.rating, puzzle.gameUrl.replace('https://lichess.org/', ''), JSON.stringify(puzzle.opening), color, card.due, card.stability, card.difficulty, card.scheduledDays, card.learningSteps, card.reps, card.lapses, card.state, card.lastReview, now],
    );
  }

  /** A failed puzzle coming back: solved cleanly it moves on; missed again it returns soon. */
  async recordReview(puzzleId: string, solvedClean: boolean, now: number, retention: number): Promise<void> {
    const row = (await this.db.select<Record<string, number | null>>(`SELECT * FROM puzzle_card WHERE puzzle_id = ?`, [puzzleId]))[0];
    if (!row) return;
    const { card } = reviewCard(rowToState(row), solvedClean ? 'good' : 'again', now, retention);
    await this.db.execute(
      `UPDATE puzzle_card SET due = ?, stability = ?, difficulty = ?, scheduled_days = ?, learning_steps = ?, reps = ?, lapses = ?, state = ?, last_review = ?, fails = fails + ? WHERE puzzle_id = ?`,
      [card.due, card.stability, card.difficulty, card.scheduledDays, card.learningSteps, card.reps, card.lapses, card.state, card.lastReview, solvedClean ? 0 : 1, puzzleId],
    );
    await this.db.execute(`INSERT INTO puzzle_log (puzzle_id, correct, kind, at) VALUES (?, ?, 'review', ?)`, [puzzleId, solvedClean ? 1 : 0, now]);
  }

  /** Failed puzzles due today (oldest first). */
  async due(now: number, limit = 100): Promise<PuzzleCardRow[]> {
    const rows = await this.db.select<Record<string, SqlValue>>(`SELECT * FROM puzzle_card WHERE due <= ? ORDER BY due, puzzle_id LIMIT ?`, [endOfLocalDay(now), limit]);
    return rows.map(toPuzzleCard);
  }

  async dueCount(now: number): Promise<number> {
    const r = await this.db.select<{ n: number }>(`SELECT COUNT(*) AS n FROM puzzle_card WHERE due <= ?`, [endOfLocalDay(now)]);
    return r[0]?.n ?? 0;
  }

  /** Repetition cards already done today, which counts against the daily limit. */
  async reviewsToday(now: number): Promise<number> {
    const r = await this.db.select<{ n: number }>(`SELECT COUNT(*) AS n FROM puzzle_log WHERE kind = 'review' AND at >= ?`, [startOfLocalDay(now)]);
    return r[0]?.n ?? 0;
  }

  async counts(): Promise<{ solved: number; cards: number }> {
    const s = await this.db.select<{ n: number }>(`SELECT COUNT(*) AS n FROM puzzle_solved`);
    const c = await this.db.select<{ n: number }>(`SELECT COUNT(*) AS n FROM puzzle_card`);
    return { solved: s[0]?.n ?? 0, cards: c[0]?.n ?? 0 };
  }
}

function toPuzzleCard(r: Record<string, SqlValue>): PuzzleCardRow {
  return {
    puzzle: {
      id: r.puzzle_id as string,
      fen: r.fen as string,
      moves: (r.moves as string).split(' '),
      rating: r.rating as number,
      gameUrl: `https://lichess.org/${r.game as string}`,
      opening: JSON.parse(r.opening as string) as string[],
    },
    color: r.color as Color,
    fails: r.fails as number,
    state: rowToState(r as Record<string, number | null>),
  };
}

// ---------------------------------------------------------------- explorer cache

/** Answers of Lichess' opening explorer, kept for a while so that a position is asked about only once. */
export class ExplorerCacheRepo {
  constructor(private db: SqlDriver) {}
  async get(key: string): Promise<{ body: string; fetchedAt: number } | undefined> {
    const r = (await this.db.select<{ body: string; fetched_at: number }>(`SELECT body, fetched_at FROM explorer_cache WHERE key = ?`, [key]))[0];
    return r ? { body: r.body, fetchedAt: r.fetched_at } : undefined;
  }
  async put(key: string, body: string, now: number): Promise<void> {
    await this.db.execute(
      `INSERT INTO explorer_cache (key, body, fetched_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET body = excluded.body, fetched_at = excluded.fetched_at`,
      [key, body, now],
    );
  }
  async purgeOlderThan(cutoff: number): Promise<void> {
    await this.db.execute(`DELETE FROM explorer_cache WHERE fetched_at < ?`, [cutoff]);
  }
  async count(): Promise<number> {
    return (await this.db.select<{ n: number }>(`SELECT COUNT(*) AS n FROM explorer_cache`))[0]?.n ?? 0;
  }
}

/** The model games found for a line, kept so that Lichess is not asked again every time the line is opened. */
export class ModelGamesRepo implements ModelGamesStore {
  constructor(private db: SqlDriver) {}
  async get(key: string): Promise<{ result: ModelGamesResult; fetchedAt: number } | undefined> {
    const r = (await this.db.select<{ result: string; fetched_at: number }>(`SELECT result, fetched_at FROM model_games WHERE key = ?`, [key]))[0];
    if (!r) return undefined;
    try {
      return { result: JSON.parse(r.result) as ModelGamesResult, fetchedAt: r.fetched_at };
    } catch {
      return undefined;
    }
  }
  async put(key: string, color: Color, result: ModelGamesResult, now: number): Promise<void> {
    await this.db.execute(
      `INSERT INTO model_games (key, color, result, fetched_at) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET color = excluded.color, result = excluded.result, fetched_at = excluded.fetched_at`,
      [key, color, JSON.stringify(result), now],
    );
  }
}

/** Positions where the user's line stops on purpose, and the stored share of games an opening covers. */
export class ExtendRepo {
  constructor(private db: SqlDriver) {}
  async stops(openingId: number): Promise<Set<string>> {
    const rows = await this.db.select<{ pos_key: string }>(`SELECT pos_key FROM opening_stop WHERE user_opening_id = ?`, [openingId]);
    return new Set(rows.map((r) => r.pos_key));
  }
  async addStop(openingId: number, posKey: string): Promise<void> {
    await this.db.execute(`INSERT OR IGNORE INTO opening_stop (user_opening_id, pos_key) VALUES (?, ?)`, [openingId, posKey]);
    await this.clearCoverage(openingId);
  }
  async removeStop(openingId: number, posKey: string): Promise<void> {
    await this.db.execute(`DELETE FROM opening_stop WHERE user_opening_id = ? AND pos_key = ?`, [openingId, posKey]);
    await this.clearCoverage(openingId);
  }
  async setCoverage(openingId: number, coverage: number, now: number): Promise<void> {
    await this.db.execute(
      `INSERT INTO opening_coverage (user_opening_id, coverage, computed_at) VALUES (?, ?, ?) ON CONFLICT(user_opening_id) DO UPDATE SET coverage = excluded.coverage, computed_at = excluded.computed_at`,
      [openingId, coverage, now],
    );
  }
  /** The stored coverage is out of date (the tree changed); it is worked out again the next time. */
  async clearCoverage(openingId: number): Promise<void> {
    await this.db.execute(`DELETE FROM opening_coverage WHERE user_opening_id = ?`, [openingId]);
  }
  async coverages(): Promise<Map<number, { coverage: number; computedAt: number }>> {
    const rows = await this.db.select<{ user_opening_id: number; coverage: number; computed_at: number }>(`SELECT * FROM opening_coverage`);
    return new Map(rows.map((r) => [r.user_opening_id, { coverage: r.coverage, computedAt: r.computed_at }]));
  }
}

// ---------------------------------------------------------------- analyses and games

export interface SavedAnalysis {
  id: number;
  name: string;
  pgn: string;
  updatedAt: number;
}

export class AnalysisRepo {
  constructor(private db: SqlDriver) {}
  async list(): Promise<SavedAnalysis[]> {
    const rows = await this.db.select<Record<string, SqlValue>>(`SELECT * FROM saved_analysis ORDER BY updated_at DESC, id DESC`);
    return rows.map((r) => ({ id: r.id as number, name: r.name as string, pgn: r.pgn as string, updatedAt: r.updated_at as number }));
  }
  async get(id: number): Promise<SavedAnalysis | undefined> {
    return (await this.list()).find((a) => a.id === id);
  }
  /** Save under a name; with an id the analysis is updated, otherwise a new one is made. Returns the id. */
  async save(name: string, pgn: string, now: number, id?: number): Promise<number> {
    if (id !== undefined && (await this.get(id))) {
      await this.db.execute(`UPDATE saved_analysis SET name = ?, pgn = ?, updated_at = ? WHERE id = ?`, [name, pgn, now, id]);
      return id;
    }
    const res = await this.db.execute(`INSERT INTO saved_analysis (name, pgn, updated_at) VALUES (?, ?, ?)`, [name, pgn, now]);
    return res.lastInsertId!;
  }
  async remove(id: number): Promise<void> {
    await this.db.execute(`DELETE FROM saved_analysis WHERE id = ?`, [id]);
  }
}

export interface PlayedGameInput {
  playedAt: number;
  level: number;
  color: Color;
  /** '*' while the game is still going. */
  result: SavedResult;
  /** How the game ended (an EndReason), '' while it is going. */
  reason: string;
  opening: string;
  eco?: string;
  hints: number;
  pgn: string;
  status?: GameStatus;
  gameType?: GameType;
  startFen?: string;
  /** The moves as UCI, so an unfinished game can be continued exactly. */
  ucis?: string[];
  /** The half-move where the game left the user's repertoire, if it did. */
  deviationPly?: number | null;
}
export interface PlayedGameRow extends Required<PlayedGameInput> {
  id: number;
  updatedAt: number;
  /** Moves in the game (0 for games saved before moves were stored; read them from the PGN then). */
  plies: number;
}

const STANDARD_START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

export class GameRepo {
  constructor(private db: SqlDriver) {}
  /** A finished (or new) game, as one row. */
  async add(g: PlayedGameInput): Promise<number> {
    return this.save(g, g.playedAt);
  }
  /** Insert a game, or update the one with `id`. Returns the id. The start date is kept when updating. */
  async save(g: PlayedGameInput & { id?: number }, now: number): Promise<number> {
    const ucis = JSON.stringify(g.ucis ?? []);
    const values = [
      g.level,
      g.color,
      g.result,
      g.reason,
      g.opening,
      g.eco ?? '',
      g.hints,
      g.pgn,
      g.status ?? 'finished',
      g.gameType ?? 'free',
      g.startFen ?? STANDARD_START,
      ucis,
      g.ucis?.length ?? 0,
      g.deviationPly ?? null,
      now,
    ];
    if (g.id !== undefined && (await this.get(g.id))) {
      await this.db.execute(
        `UPDATE played_game SET level = ?, color = ?, result = ?, reason = ?, opening = ?, eco = ?, hints = ?, pgn = ?, status = ?, game_type = ?, start_fen = ?, ucis = ?, plies = ?, deviation_ply = ?, updated_at = ? WHERE id = ?`,
        [...values, g.id],
      );
      return g.id;
    }
    const res = await this.db.execute(
      `INSERT INTO played_game (played_at, level, color, result, reason, opening, eco, hints, pgn, status, game_type, start_fen, ucis, plies, deviation_ply, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [g.playedAt, ...values],
    );
    return res.lastInsertId!;
  }
  async list(): Promise<PlayedGameRow[]> {
    const rows = await this.db.select<Record<string, SqlValue>>(`SELECT * FROM played_game ORDER BY played_at DESC, id DESC`);
    return rows.map(toRow);
  }
  async get(id: number): Promise<PlayedGameRow | undefined> {
    const rows = await this.db.select<Record<string, SqlValue>>(`SELECT * FROM played_game WHERE id = ?`, [id]);
    return rows[0] ? toRow(rows[0]) : undefined;
  }
  async remove(id: number): Promise<void> {
    await this.db.execute(`DELETE FROM played_game WHERE id = ?`, [id]);
  }
}

function toRow(r: Record<string, SqlValue>): PlayedGameRow {
  return {
    id: r.id as number,
    playedAt: r.played_at as number,
    updatedAt: r.updated_at as number,
    level: r.level as number,
    color: r.color as Color,
    result: r.result as SavedResult,
    reason: r.reason as string,
    opening: r.opening as string,
    eco: r.eco as string,
    hints: r.hints as number,
    pgn: r.pgn as string,
    status: r.status as GameStatus,
    gameType: r.game_type as GameType,
    startFen: r.start_fen as string,
    ucis: parseUcis(r.ucis as string),
    plies: r.plies as number,
    deviationPly: (r.deviation_ply as number | null) ?? null,
  };
}

/** A master game the user starred: kept with its PGN, so it can be read offline. */
export interface StarredMaster {
  id: string;
  pgn: string;
  white: string;
  black: string;
  whiteRating?: number;
  blackRating?: number;
  year?: number;
  result: string;
  savedAt: number;
}

export class StarredMasterRepo {
  constructor(private db: SqlDriver) {}
  async list(): Promise<StarredMaster[]> {
    const rows = await this.db.select<Record<string, SqlValue>>(`SELECT * FROM starred_master_game ORDER BY saved_at DESC, id`);
    return rows.map(toStarred);
  }
  async get(id: string): Promise<StarredMaster | undefined> {
    const rows = await this.db.select<Record<string, SqlValue>>(`SELECT * FROM starred_master_game WHERE id = ?`, [id]);
    return rows[0] ? toStarred(rows[0]) : undefined;
  }
  async star(g: Omit<StarredMaster, 'savedAt'>, now: number): Promise<void> {
    await this.db.execute(
      `INSERT INTO starred_master_game (id, pgn, white, black, white_rating, black_rating, year, result, saved_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET pgn = excluded.pgn`,
      [g.id, g.pgn, g.white, g.black, g.whiteRating ?? null, g.blackRating ?? null, g.year ?? null, g.result, now],
    );
  }
  async unstar(id: string): Promise<void> {
    await this.db.execute(`DELETE FROM starred_master_game WHERE id = ?`, [id]);
  }
}

function toStarred(r: Record<string, SqlValue>): StarredMaster {
  return {
    id: String(r.id),
    pgn: String(r.pgn),
    white: String(r.white),
    black: String(r.black),
    whiteRating: r.white_rating == null ? undefined : Number(r.white_rating),
    blackRating: r.black_rating == null ? undefined : Number(r.black_rating),
    year: r.year == null ? undefined : Number(r.year),
    result: String(r.result),
    savedAt: Number(r.saved_at),
  };
}

export interface LibraryImport {
  id: number;
  name: string;
  status: 'running' | 'done';
  games: number;
  startedAt: number;
}
export interface LibraryGame {
  id: number;
  importId: number;
  white: string;
  black: string;
  year?: number;
  result: string;
  opening: string;
  /** ECO code, empty when the game has none. */
  eco: string;
}
export interface LibrarySearch {
  player?: string;
  opening?: string;
  year?: number;
  /** Collections (import ids) left out of the search. */
  excludeImports?: number[];
}

/** SQL that keeps out the games of the given imports; nothing when there are none to leave out. */
function excludeImportsSql(column: string, ids: number[] | undefined): { sql: string; args: number[] } {
  const list = [...new Set(ids ?? [])];
  if (list.length === 0) return { sql: '', args: [] };
  return { sql: ` AND ${column} NOT IN (${list.map(() => '?').join(', ')})`, args: list };
}

/**
 * The user's own PGN collections. An import is written in steps and marked "done" only at the end; a cancelled or
 * interrupted import is removed completely, so no half collection is ever searched.
 */
/** Rows in one INSERT of positions: two values each, well under SQLite's limit of 32,766 values per statement. */
const POSITION_ROWS_PER_INSERT = 5000;

export class LibraryRepo {
  constructor(private db: SqlDriver) {}

  async startImport(name: string, now: number): Promise<number> {
    const r = await this.db.execute(`INSERT INTO pgn_import (name, status, games, started_at) VALUES (?, 'running', 0, ?)`, [name, now]);
    return Number(r.lastInsertId);
  }

  /**
   * Store games and their indexed positions for an import that is still running. Every statement is a round trip to the
   * database and its own write, so the games go in with one INSERT for the whole part, and the positions in a few big ones.
   * The new games get consecutive ids (one statement, one writer), so their ids follow from the last one.
   */
  async addGames(importId: number, games: { pgn: string; white: string; black: string; year?: number; result: string; opening: string; eco?: string; positions: string[] }[]): Promise<void> {
    if (games.length === 0) return;
    const r = await this.db.execute(
      `INSERT INTO pgn_game (import_id, white, black, year, result, opening, eco, pgn) VALUES ${games.map(() => '(?, ?, ?, ?, ?, ?, ?, ?)').join(', ')}`,
      games.flatMap((g) => [importId, g.white, g.black, g.year ?? null, g.result, g.opening, g.eco ?? '', g.pgn]),
    );
    const firstId = Number(r.lastInsertId) - games.length + 1;
    const rows: [string, number][] = [];
    games.forEach((g, i) => g.positions.forEach((fen) => rows.push([fen, firstId + i])));
    for (let i = 0; i < rows.length; i += POSITION_ROWS_PER_INSERT) {
      const part = rows.slice(i, i + POSITION_ROWS_PER_INSERT);
      await this.db.execute(
        `INSERT OR IGNORE INTO pgn_position (fen, game_id) VALUES ${part.map(() => '(?, ?)').join(', ')}`,
        part.flatMap(([fen, id]) => [fen, id]),
      );
    }
    await this.db.execute(`UPDATE pgn_import SET games = games + ? WHERE id = ?`, [games.length, importId]);
  }

  async finishImport(importId: number): Promise<void> {
    await this.db.execute(`UPDATE pgn_import SET status = 'done' WHERE id = ?`, [importId]);
  }

  /** Remove everything an import wrote. Used when the user cancels, when it fails, and at start-up for leftovers. */
  async removeImport(importId: number): Promise<void> {
    await this.db.execute(`DELETE FROM pgn_position WHERE game_id IN (SELECT id FROM pgn_game WHERE import_id = ?)`, [importId]);
    await this.db.execute(`DELETE FROM pgn_game WHERE import_id = ?`, [importId]);
    await this.db.execute(`DELETE FROM lichess_game WHERE import_id = ?`, [importId]);
    await this.db.execute(`DELETE FROM pgn_import WHERE id = ?`, [importId]);
  }

  /** Which of these Lichess games the collection has had already (also those the user deleted: they do not come back). */
  async knownLichessIds(importId: number, ids: string[]): Promise<Set<string>> {
    const known = new Set<string>();
    for (let at = 0; at < ids.length; at += POSITION_ROWS_PER_INSERT) {
      const part = ids.slice(at, at + POSITION_ROWS_PER_INSERT);
      const rows = await this.db.select<{ lichess_id: string }>(`SELECT lichess_id FROM lichess_game WHERE import_id = ? AND lichess_id IN (${part.map(() => '?').join(', ')})`, [importId, ...part]);
      for (const r of rows) known.add(String(r.lichess_id));
    }
    return known;
  }

  async addLichessIds(importId: number, ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.db.execute(`INSERT OR IGNORE INTO lichess_game (import_id, lichess_id) VALUES ${ids.map(() => '(?, ?)').join(', ')}`, ids.flatMap((id) => [importId, id]));
  }

  /** Remove one game of a collection. A collection left without games goes too. */
  async removeGame(gameId: number): Promise<void> {
    const rows = await this.db.select<{ import_id: number }>(`SELECT import_id FROM pgn_game WHERE id = ?`, [gameId]);
    if (!rows[0]) return;
    const importId = Number(rows[0].import_id);
    await this.db.execute(`DELETE FROM pgn_position WHERE game_id = ?`, [gameId]);
    await this.db.execute(`DELETE FROM pgn_game WHERE id = ?`, [gameId]);
    await this.db.execute(`UPDATE pgn_import SET games = MAX(0, games - 1) WHERE id = ?`, [importId]);
    const left = await this.db.select<{ n: number }>(`SELECT COUNT(*) AS n FROM pgn_game WHERE import_id = ?`, [importId]);
    const synced = await this.db.select(`SELECT 1 FROM lichess_game WHERE import_id = ? LIMIT 1`, [importId]);
    if (Number(left[0]?.n ?? 0) === 0 && synced.length === 0) await this.db.execute(`DELETE FROM pgn_import WHERE id = ?`, [importId]);
  }

  async gamesWithoutEco(afterId: number, limit: number): Promise<{ id: number; pgn: string }[]> {
    const rows = await this.db.select<{ id: number; pgn: string }>(
      `SELECT id, pgn FROM pgn_game WHERE eco = '' AND id > ? AND import_id IN (SELECT id FROM pgn_import WHERE status = 'done') ORDER BY id LIMIT ?`,
      [afterId, limit],
    );
    return rows.map((r) => ({ id: Number(r.id), pgn: String(r.pgn) }));
  }

  /** The ECO code of several games in one statement; a game without a name of its opening gets the catalog's. */
  async setEco(rows: { id: number; eco: string; opening: string }[]): Promise<void> {
    if (rows.length === 0) return;
    const ecoCases = rows.map(() => 'WHEN ? THEN ?').join(' ');
    const nameCases = rows.map(() => 'WHEN ? THEN ?').join(' ');
    await this.db.execute(
      `UPDATE pgn_game SET eco = CASE id ${ecoCases} END, opening = CASE WHEN opening = '' THEN CASE id ${nameCases} END ELSE opening END WHERE id IN (${rows.map(() => '?').join(', ')})`,
      [...rows.flatMap((r) => [r.id, r.eco]), ...rows.flatMap((r) => [r.id, r.opening]), ...rows.map((r) => r.id)],
    );
  }

  /** Imports that never finished (the app closed during one) are removed completely. */
  async dropUnfinished(): Promise<void> {
    const rows = await this.db.select<{ id: number }>(`SELECT id FROM pgn_import WHERE status = 'running'`);
    for (const r of rows) await this.removeImport(Number(r.id));
  }

  async imports(): Promise<LibraryImport[]> {
    const rows = await this.db.select<Record<string, SqlValue>>(`SELECT * FROM pgn_import WHERE status = 'done' ORDER BY started_at DESC, id DESC`);
    return rows.map((r) => ({ id: Number(r.id), name: String(r.name), status: 'done', games: Number(r.games), startedAt: Number(r.started_at) }));
  }

  /** Games (of finished imports) whose name, opening or year match. Empty search gives the newest games. */
  async search(q: LibrarySearch, limit = 200): Promise<LibraryGame[]> {
    const where = [`g.import_id IN (SELECT id FROM pgn_import WHERE status = 'done')`];
    const args: SqlValue[] = [];
    if (q.player?.trim()) {
      where.push(`(g.white LIKE ? OR g.black LIKE ?)`);
      const like = `%${q.player.trim()}%`;
      args.push(like, like);
    }
    if (q.opening?.trim()) {
      const eco = ecoQuery(q.opening);
      if (eco) {
        // an ECO code, or the first letter and digit of a range: matched on the code, and still on the name
        where.push(`(g.eco LIKE ? OR g.opening LIKE ?)`);
        args.push(`${eco.prefix}%`, `%${q.opening.trim()}%`);
      } else {
        where.push(`g.opening LIKE ?`);
        args.push(`%${q.opening.trim()}%`);
      }
    }
    if (q.year) {
      where.push(`g.year = ?`);
      args.push(q.year);
    }
    const left = excludeImportsSql('g.import_id', q.excludeImports);
    const rows = await this.db.select<Record<string, SqlValue>>(
      `SELECT g.id, g.import_id, g.white, g.black, g.year, g.result, g.opening, g.eco FROM pgn_game g WHERE ${where.join(' AND ')}${left.sql} ORDER BY g.id DESC LIMIT ?`,
      [...args, ...left.args, limit],
    );
    return rows.map(toLibraryGame);
  }

  /** Games of finished imports that reached a position (placement, side, castling and en passant as in the FEN). */
  async gamesAtPosition(key: string, limit = 50, excludeImports: number[] = []): Promise<LibraryGame[]> {
    const left = excludeImportsSql('g.import_id', excludeImports);
    const rows = await this.db.select<Record<string, SqlValue>>(
      `SELECT g.id, g.import_id, g.white, g.black, g.year, g.result, g.opening, g.eco
       FROM pgn_position p JOIN pgn_game g ON g.id = p.game_id
       WHERE p.fen = ? AND g.import_id IN (SELECT id FROM pgn_import WHERE status = 'done')${left.sql} ORDER BY g.id DESC LIMIT ?`,
      [key, ...left.args, limit],
    );
    return rows.map(toLibraryGame);
  }

  async gamePgn(id: number): Promise<string | undefined> {
    const rows = await this.db.select<{ pgn: string }>(`SELECT pgn FROM pgn_game WHERE id = ?`, [id]);
    return rows[0]?.pgn;
  }
}

function toLibraryGame(r: Record<string, SqlValue>): LibraryGame {
  return {
    id: Number(r.id),
    importId: Number(r.import_id),
    white: String(r.white),
    black: String(r.black),
    year: r.year == null ? undefined : Number(r.year),
    result: String(r.result),
    opening: String(r.opening),
    eco: String(r.eco ?? ''),
  };
}

export class Repos {
  readonly settings: SettingsRepo;
  readonly studies: StudyRepo;
  readonly authors: AuthorRepo;
  readonly openings: OpeningRepo;
  readonly cards: CardRepo;
  readonly puzzles: PuzzleRepo;
  readonly explorerCache: ExplorerCacheRepo;
  readonly extend: ExtendRepo;
  readonly analyses: AnalysisRepo;
  readonly games: GameRepo;
  readonly starredMasters: StarredMasterRepo;
  readonly library: LibraryRepo;
  readonly modelGames: ModelGamesRepo;
  constructor(readonly db: SqlDriver) {
    this.settings = new SettingsRepo(db);
    this.studies = new StudyRepo(db);
    this.authors = new AuthorRepo(db);
    this.openings = new OpeningRepo(db);
    this.cards = new CardRepo(db);
    this.puzzles = new PuzzleRepo(db);
    this.explorerCache = new ExplorerCacheRepo(db);
    this.extend = new ExtendRepo(db);
    this.analyses = new AnalysisRepo(db);
    this.games = new GameRepo(db);
    this.starredMasters = new StarredMasterRepo(db);
    this.library = new LibraryRepo(db);
    this.modelGames = new ModelGamesRepo(db);
  }
}
