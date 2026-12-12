import type { SqlDriver } from './driver';

/** Append-only list of migrations. Never edit one that has shipped. */
export const MIGRATIONS: string[][] = [
  [
    `CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,

    // Lichess studies indexed from followed/curated authors (a local cache; authors keep their rights).
    `CREATE TABLE IF NOT EXISTS study (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      author TEXT NOT NULL,
      source_url TEXT NOT NULL,
      license TEXT NOT NULL DEFAULT 'author-owned',
      updated_at INTEGER NOT NULL DEFAULT 0,
      last_modified TEXT,
      state TEXT NOT NULL DEFAULT 'pending',
      chapter_count INTEGER NOT NULL DEFAULT 0
    )`,
    `CREATE INDEX IF NOT EXISTS idx_study_author ON study(author)`,
    `CREATE TABLE IF NOT EXISTS study_chapter (
      id TEXT PRIMARY KEY,
      study_id TEXT NOT NULL,
      chapter_id TEXT NOT NULL,
      name TEXT NOT NULL,
      eco TEXT,
      opening TEXT,
      orientation TEXT,
      pgn TEXT NOT NULL,
      matched_opening_id TEXT,
      match_via TEXT NOT NULL DEFAULT 'none',
      plies INTEGER NOT NULL DEFAULT 0
    )`,
    `CREATE INDEX IF NOT EXISTS idx_chapter_study ON study_chapter(study_id)`,
    `CREATE INDEX IF NOT EXISTS idx_chapter_opening ON study_chapter(matched_opening_id)`,

    `CREATE TABLE IF NOT EXISTS followed_author (
      username TEXT PRIMARY KEY,
      origin TEXT NOT NULL,            -- 'curated' | 'user'
      reason TEXT NOT NULL DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 1,
      listed_at INTEGER,
      added_at INTEGER NOT NULL
    )`,

    // What the user trains. 'mode' keeps room for the later Play phase.
    `CREATE TABLE IF NOT EXISTS user_opening (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      color TEXT NOT NULL,
      catalog_opening_id TEXT,
      source_kind TEXT NOT NULL,       -- 'study' | 'chapter' | 'pgn'
      source_study_id TEXT,
      source_chapter_id TEXT,
      source_url TEXT,
      author TEXT,
      start_fen TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS move_node (
      user_opening_id INTEGER NOT NULL,
      idx INTEGER NOT NULL,
      parent_idx INTEGER,
      ply INTEGER NOT NULL,
      san TEXT NOT NULL,
      uci TEXT NOT NULL,
      fen_before TEXT NOT NULL,
      fen TEXT NOT NULL,
      comment TEXT NOT NULL DEFAULT '',
      shapes TEXT NOT NULL DEFAULT '[]',
      is_user_move INTEGER NOT NULL,
      PRIMARY KEY (user_opening_id, idx)
    )`,
    `CREATE TABLE IF NOT EXISTS review_card (
      user_opening_id INTEGER NOT NULL,
      node_idx INTEGER NOT NULL,
      due INTEGER NOT NULL,
      stability REAL NOT NULL,
      difficulty REAL NOT NULL,
      scheduled_days REAL NOT NULL,
      learning_steps INTEGER NOT NULL,
      reps INTEGER NOT NULL,
      lapses INTEGER NOT NULL,
      state INTEGER NOT NULL,
      last_review INTEGER,
      fails INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (user_opening_id, node_idx)
    )`,
    `CREATE TABLE IF NOT EXISTS review_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_opening_id INTEGER NOT NULL,
      node_idx INTEGER NOT NULL,
      rating TEXT NOT NULL,
      state_before INTEGER NOT NULL,
      due INTEGER NOT NULL,
      stability REAL NOT NULL,
      difficulty REAL NOT NULL,
      scheduled_days REAL NOT NULL,
      reviewed_at INTEGER NOT NULL,
      duration_ms INTEGER NOT NULL,
      wrong_attempts INTEGER NOT NULL,
      hint_used INTEGER NOT NULL,
      was_new INTEGER NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS idx_log_time ON review_log(reviewed_at)`,
    // Opening lines the user has finished reviewing in Learn mode.
    `CREATE TABLE IF NOT EXISTS learned_line (
      user_opening_id INTEGER NOT NULL,
      leaf_idx INTEGER NOT NULL,
      learned_at INTEGER NOT NULL,
      PRIMARY KEY (user_opening_id, leaf_idx)
    )`,
  ],
  // 2: count failed indexing attempts so a broken study is retried only a few times
  [`ALTER TABLE study ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0`],
  // 3: tactics puzzles. Failed puzzles become FSRS cards; cleanly solved ones are remembered so they are not shown again.
  [
    `CREATE TABLE IF NOT EXISTS puzzle_card (
      puzzle_id TEXT PRIMARY KEY,
      fen TEXT NOT NULL,
      moves TEXT NOT NULL,
      rating INTEGER NOT NULL,
      game TEXT NOT NULL,
      opening TEXT NOT NULL,           -- JSON array: family, variant, sub-variant
      color TEXT NOT NULL,
      due INTEGER NOT NULL,
      stability REAL NOT NULL,
      difficulty REAL NOT NULL,
      scheduled_days REAL NOT NULL,
      learning_steps INTEGER NOT NULL,
      reps INTEGER NOT NULL,
      lapses INTEGER NOT NULL,
      state INTEGER NOT NULL,
      last_review INTEGER,
      fails INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS puzzle_solved (puzzle_id TEXT PRIMARY KEY, solved_at INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS puzzle_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      puzzle_id TEXT NOT NULL,
      correct INTEGER NOT NULL,
      kind TEXT NOT NULL,              -- 'new' (from the Tactics button) | 'review' (a failed puzzle coming back)
      at INTEGER NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS idx_puzzle_log_at ON puzzle_log(at)`,
  ],
  // 4: built repertoires (where each move comes from, and the choices the repertoire was built with) and the explorer cache
  [
    `ALTER TABLE move_node ADD COLUMN source TEXT`,
    `ALTER TABLE user_opening ADD COLUMN build_opts TEXT`,
    `CREATE TABLE IF NOT EXISTS explorer_cache (
      key TEXT PRIMARY KEY,
      body TEXT NOT NULL,
      fetched_at INTEGER NOT NULL
    )`,
  ],
  // 5: lines the user ended on purpose ("my line stops here"), and how much of the user's games an opening covers
  [
    `CREATE TABLE IF NOT EXISTS opening_stop (
      user_opening_id INTEGER NOT NULL,
      pos_key TEXT NOT NULL,           -- first four FEN fields: survives renumbering and transpositions
      PRIMARY KEY (user_opening_id, pos_key)
    )`,
    `CREATE TABLE IF NOT EXISTS opening_coverage (
      user_opening_id INTEGER PRIMARY KEY,
      coverage REAL NOT NULL,
      computed_at INTEGER NOT NULL
    )`,
  ],
  // 6: saved analyses ("My analyses") and games played against the computer ("My games")
  [
    `CREATE TABLE IF NOT EXISTS saved_analysis (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      pgn TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS played_game (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      played_at INTEGER NOT NULL,
      level INTEGER NOT NULL,
      color TEXT NOT NULL,             -- the side the user played
      result TEXT NOT NULL,            -- 1-0, 0-1, 1/2-1/2
      reason TEXT NOT NULL,
      opening TEXT NOT NULL DEFAULT '',
      hints INTEGER NOT NULL DEFAULT 0,
      pgn TEXT NOT NULL
    )`,
  ],
  // Roles of the user's moves: a position can have several of them. Each has a role (main or alternative) and can be
  // trained or only accepted. Existing data: the first move of a position is main, all stay trained, nothing is asked.
  [
    `ALTER TABLE move_node ADD COLUMN main INTEGER NOT NULL DEFAULT 1`,
    `ALTER TABLE move_node ADD COLUMN trained INTEGER NOT NULL DEFAULT 1`,
    `ALTER TABLE move_node ADD COLUMN decided INTEGER NOT NULL DEFAULT 1`,
    `UPDATE move_node SET main = 0 WHERE is_user_move = 1 AND EXISTS (
       SELECT 1 FROM move_node m2 WHERE m2.user_opening_id = move_node.user_opening_id AND m2.is_user_move = 1
         AND m2.fen_before = move_node.fen_before AND m2.idx < move_node.idx)`,
  ],
  // 8: games against the computer are saved while they are played ("ongoing" can be continued), with their moves,
  // the ply where they left the user's repertoire and the opening code. Games saved before are "finished" free games.
  [
    `ALTER TABLE played_game ADD COLUMN status TEXT NOT NULL DEFAULT 'finished'`,
    `ALTER TABLE played_game ADD COLUMN game_type TEXT NOT NULL DEFAULT 'free'`,
    `ALTER TABLE played_game ADD COLUMN start_fen TEXT NOT NULL DEFAULT 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'`,
    `ALTER TABLE played_game ADD COLUMN ucis TEXT NOT NULL DEFAULT '[]'`,
    `ALTER TABLE played_game ADD COLUMN plies INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE played_game ADD COLUMN deviation_ply INTEGER`,
    `ALTER TABLE played_game ADD COLUMN eco TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE played_game ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0`,
    `UPDATE played_game SET updated_at = played_at`,
  ],
  // 9: one chosen move per position. `main` says which move is chosen (0 = set aside). `trained` is the move is
  // trained: chosen, and not below a set-aside move. No question is left open any more (the choice is made in
  // "Clean up"). Cards of set-aside moves are kept, so nothing is lost if the user chooses them later.
  [
    `UPDATE move_node SET trained = main WHERE is_user_move = 1`,
    // a move below a set-aside move is not trained either (the chosen moves below it included)
    `WITH RECURSIVE below(oid, idx) AS (
       SELECT user_opening_id, idx FROM move_node WHERE is_user_move = 1 AND main = 0
       UNION ALL
       SELECT m.user_opening_id, m.idx FROM move_node m JOIN below b ON m.user_opening_id = b.oid AND m.parent_idx = b.idx
     )
     UPDATE move_node SET trained = 0 WHERE EXISTS (SELECT 1 FROM below b WHERE b.oid = move_node.user_opening_id AND b.idx = move_node.idx)`,
    `UPDATE move_node SET decided = 1 WHERE is_user_move = 1`,
  ],
  // master games the user starred (kept for offline viewing) and the user's own PGN collections
  [
    `CREATE TABLE IF NOT EXISTS starred_master_game (
      id TEXT PRIMARY KEY, pgn TEXT NOT NULL, white TEXT NOT NULL, black TEXT NOT NULL,
      white_rating INTEGER, black_rating INTEGER, year INTEGER, result TEXT NOT NULL, saved_at INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS pgn_import (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, status TEXT NOT NULL, games INTEGER NOT NULL DEFAULT 0, started_at INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS pgn_game (
      id INTEGER PRIMARY KEY AUTOINCREMENT, import_id INTEGER NOT NULL, white TEXT NOT NULL, black TEXT NOT NULL,
      year INTEGER, result TEXT NOT NULL, opening TEXT NOT NULL, pgn TEXT NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS pgn_game_import ON pgn_game (import_id)`,
    `CREATE TABLE IF NOT EXISTS pgn_position (fen TEXT NOT NULL, game_id INTEGER NOT NULL, PRIMARY KEY (fen, game_id))`,
    `CREATE INDEX IF NOT EXISTS pgn_position_game ON pgn_position (game_id)`,
  ],
  // model games per line: the master games that followed a line longest (references and the counted result, not PGN)
  [
    `CREATE TABLE IF NOT EXISTS model_games (
      key TEXT PRIMARY KEY, color TEXT NOT NULL, result TEXT NOT NULL, fetched_at INTEGER NOT NULL)`,
  ],
  // the ECO code of every game of the collection, upper case, so a search for "B1" is a range in an index
  [
    `ALTER TABLE pgn_game ADD COLUMN eco TEXT NOT NULL DEFAULT ''`,
    `CREATE INDEX IF NOT EXISTS pgn_game_eco ON pgn_game (eco)`,
  ],
  // the Lichess games already fetched into a synced collection, so none is added twice
  [
    `CREATE TABLE IF NOT EXISTS lichess_game (import_id INTEGER NOT NULL, lichess_id TEXT NOT NULL, PRIMARY KEY (import_id, lichess_id))`,
  ],
];

export async function migrate(db: SqlDriver): Promise<void> {
  await db.execute(`CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
  const rows = await db.select<{ value: string }>(`SELECT value FROM meta WHERE key = 'schema_version'`);
  let version = rows[0] ? Number(rows[0].value) : 0;
  while (version < MIGRATIONS.length) {
    for (const sql of MIGRATIONS[version]!) await db.execute(sql);
    version++;
    await db.execute(`INSERT INTO meta (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [
      String(version),
    ]);
  }
}
