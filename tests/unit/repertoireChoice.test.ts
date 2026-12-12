import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { applyChoices, chooseMove, findConflicts, isSetAside, normalizeChoices, positionKey, trainableNodeIds } from '../../src/core/repertoireChoice';
import { mergeTrees, treeFromPgn } from '../../src/core/pgn';
import { buildLines } from '../../src/core/tree';
import type { OpeningTree } from '../../src/core/types';
import { MIGRATIONS, migrate } from '../../src/data/schema';
import type { SqlDriver, SqlValue } from '../../src/data/driver';
import { Repos } from '../../src/data/repositories';
import { memoryDb } from './nodeDriver';

const NOW = new Date('2026-03-10T10:00:00').getTime();

// After 2...Nc6 White can play 3.Bc4 or 3.Bb5 (Bb5 has a line of its own below it)
const PGN = `[Event "t"]
[Result "*"]

1. e4 e5 2. Nf3 Nc6 3. Bc4 ( 3. Bb5 a6 4. Ba4 ) 3... Bc5 4. c3 *
`;

const idOf = (t: OpeningTree, san: string) => t.nodes.find((n) => n.san === san)!.id;

describe('position key', () => {
  it('leaves out the move counters, so transpositions share a key', () => {
    expect(positionKey('r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3')).toBe(
      positionKey('r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 0 3'),
    );
  });
});

describe('conflicts', () => {
  it('a position with two of the user moves is a conflict; the first one in the tree is chosen', () => {
    const tree = treeFromPgn(PGN, 'white')!;
    const conflicts = findConflicts(tree);
    expect(conflicts).toHaveLength(1);
    const c = conflicts[0]!;
    expect(c.options.map((o) => o.san)).toEqual(['Bc4', 'Bb5']);
    expect(c.options.find((o) => o.chosen)?.san).toBe('Bc4');
  });

  it('finds the conflict when the same position is reached by another move order (transposition)', () => {
    // 1.e4 e5 2.Nf3 Nc6 3.Bc4 and 1.Nf3 Nc6 2.e4 e5 3.Bb5 reach the same position before White's third move
    const a = treeFromPgn(`[Result "*"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 *\n`, 'white')!;
    const b = treeFromPgn(`[Result "*"]\n\n1. e4 Nc6 2. Nf3 e5 3. Bb5 *\n`, 'white')!;
    const merged = mergeTrees([a, b])!;
    const conflicts = findConflicts(merged);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]!.options.map((o) => o.san).sort()).toEqual(['Bb5', 'Bc4']);
  });

  it('the same move reached twice is one option, not a conflict', () => {
    const a = treeFromPgn(`[Result "*"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 *\n`, 'white')!;
    const b = treeFromPgn(`[Result "*"]\n\n1. e4 Nc6 2. Nf3 e5 3. Bc4 Nf6 *\n`, 'white')!;
    const merged = mergeTrees([a, b])!;
    expect(findConflicts(merged)).toHaveLength(0);
  });

  it('opponent moves that branch are not conflicts', () => {
    const tree = treeFromPgn(`[Result "*"]\n\n1. e4 e5 ( 1... c5 ) 2. Nf3 *\n`, 'white')!;
    expect(findConflicts(tree)).toHaveLength(0);
  });
});

describe('choosing a move', () => {
  it('choosing one move sets the others aside and keeps them in the tree', () => {
    const tree = treeFromPgn(PGN, 'white')!;
    const conflict = findConflicts(tree)[0]!;
    const { tree: next, changes } = chooseMove(tree, conflict.key, 'f1b5');
    expect(next.nodes).toHaveLength(tree.nodes.length); // nothing deleted
    expect(changes).toEqual([{ idx: idOf(tree, 'Bc4'), main: false }]); // Bb5 is chosen already in the stored form
    expect(isSetAside(next.nodes[idOf(tree, 'Bc4')]!)).toBe(true);
    expect(isSetAside(next.nodes[idOf(tree, 'Bb5')]!)).toBe(false);
    expect(findConflicts(next)[0]!.options.find((o) => o.chosen)?.san).toBe('Bb5');
  });

  it('a set-aside move is not trained, nor anything hanging below it; the chosen line is', () => {
    const tree = treeFromPgn(PGN, 'white')!;
    const conflict = findConflicts(tree)[0]!;
    const before = trainable(tree);
    expect(before.has(idOf(tree, 'Bc4'))).toBe(true);
    expect(before.has(idOf(tree, 'Bb5'))).toBe(true);
    const { tree: next } = chooseMove(tree, conflict.key, tree.nodes[idOf(tree, 'Bc4')]!.uci);
    // Bb5 is now set aside: Bb5, a6 and Ba4 are not trained; Bc4, Bc5 and c3 still are
    const set = trainable(next);
    expect(set.has(idOf(tree, 'Bb5'))).toBe(false);
    expect(set.has(idOf(tree, 'a6'))).toBe(false);
    expect(set.has(idOf(tree, 'Ba4'))).toBe(false);
    expect(set.has(idOf(tree, 'Bc4'))).toBe(true);
    expect(set.has(idOf(tree, 'c3'))).toBe(true);
  });

  it('applyChoices returns only the roles that changed', () => {
    const tree = treeFromPgn(PGN, 'white')!;
    const key = findConflicts(tree)[0]!.key;
    // Bc4 is chosen already (no role stored yet counts as chosen): only Bb5 changes
    const { changes } = applyChoices(tree, new Map([[key, 'f1c4']]));
    expect(changes).toEqual([{ idx: idOf(tree, 'Bb5'), main: false }]);
  });
});

describe('repairing old choices', () => {
  it('two chosen moves in one position: the first stays chosen', () => {
    const tree = treeFromPgn(PGN, 'white')!;
    const broken: OpeningTree = {
      ...tree,
      nodes: tree.nodes.map((n) => (n.isUserMove && (n.san === 'Bc4' || n.san === 'Bb5') ? { ...n, main: true } : n)),
    };
    const { tree: fixed, changes } = normalizeChoices(broken);
    expect(fixed.nodes[idOf(tree, 'Bc4')]!.main).toBe(true);
    expect(fixed.nodes[idOf(tree, 'Bb5')]!.main).toBe(false);
    expect(changes).toEqual([{ idx: idOf(tree, 'Bb5'), main: false }]);
  });

  it('no chosen move in a position: the first one is chosen', () => {
    const tree = treeFromPgn(PGN, 'white')!;
    const broken: OpeningTree = {
      ...tree,
      nodes: tree.nodes.map((n) => (n.isUserMove && (n.san === 'Bc4' || n.san === 'Bb5') ? { ...n, main: false } : n)),
    };
    const { tree: fixed } = normalizeChoices(broken);
    expect(fixed.nodes[idOf(tree, 'Bc4')]!.main).toBe(true);
    expect(fixed.nodes[idOf(tree, 'Bb5')]!.main).toBe(false);
  });

  it('a single move that was set aside is chosen again (it is the only one)', () => {
    const tree = treeFromPgn(`[Result "*"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 *\n`, 'white')!;
    const broken: OpeningTree = { ...tree, nodes: tree.nodes.map((n) => (n.san === 'Bc4' ? { ...n, main: false } : n)) };
    expect(normalizeChoices(broken).tree.nodes[idOf(tree, 'Bc4')]!.main).toBe(true);
  });
});

// trainable nodes of a tree (helper for readability)
function trainable(t: OpeningTree): Set<number> {
  return trainableNodeIds(t);
}

describe('stored choices', () => {
  let repos: Repos;
  beforeEach(async () => {
    repos = new Repos(await memoryDb());
  });

  it('a saved choice is read back, and set-aside moves stay stored', async () => {
    const tree = treeFromPgn(PGN, 'white')!;
    const id = await repos.openings.create({ name: 'Two bishops', color: 'white', sourceKind: 'pgn' }, tree, NOW);
    const loaded = (await repos.openings.getTree(id, 'white'))!;
    const key = findConflicts(loaded)[0]!.key;
    const { changes } = chooseMove(loaded, key, 'f1b5');
    await repos.openings.setChosen(id, changes);
    const after = (await repos.openings.getTree(id, 'white'))!;
    expect(after.nodes).toHaveLength(loaded.nodes.length);
    expect(findConflicts(after)[0]!.options.find((o) => o.chosen)?.san).toBe('Bb5');
    const bc4 = after.nodes[idOf(after, 'Bc4')]!;
    expect(bc4).toMatchObject({ main: false, trained: false });
  });
});

describe('migration 9 on data from before', () => {
  /** A database at version 8, filled the way the app stored repertoires then. */
  async function oldDb(): Promise<SqlDriver> {
    const db = new DatabaseSync(':memory:');
    const driver: SqlDriver = {
      async execute(sql, params: SqlValue[] = []) {
        const r = db.prepare(sql).run(...params);
        return { rowsAffected: Number(r.changes), lastInsertId: Number(r.lastInsertRowid) };
      },
      async select<T>(sql: string, params: SqlValue[] = []) {
        return db.prepare(sql).all(...params) as T[];
      },
    };
    for (const group of MIGRATIONS.slice(0, 8)) for (const sql of group) await driver.execute(sql);
    await driver.execute(`INSERT INTO meta (key, value) VALUES ('schema_version', '8')`);
    await driver.execute(`INSERT INTO user_opening (id, name, color, source_kind, start_fen, created_at) VALUES (1, 'Old', 'white', 'pgn', 'start', 0)`);
    // White's moves after 2...Nc6: 3.Bc4 (chosen, trained), 3.Bb5 (an alternative that was trained before) and 4.Ba4
    // below it (trained before); Black's 3...a6 (not a user move) is in between
    // [idx, is_user_move, parent_idx, san, main, trained, decided] as the app stored them at version 8
    const rows: [number, number, number, string, number, number, number][] = [
      [1, 1, 0, 'Bc4', 1, 1, 1],
      [2, 1, 0, 'Bb5', 0, 1, 0],
      [3, 0, 2, 'a6', 0, 0, 0],
      [4, 1, 3, 'Ba4', 1, 1, 1],
    ];
    for (const [idx, isUser, parent, san, main, trained, decided] of rows) {
      await driver.execute(
        `INSERT INTO move_node (user_opening_id, idx, parent_idx, ply, san, uci, fen_before, fen, is_user_move, main, trained, decided)
         VALUES (1, ?, ?, 5, ?, 'x', 'p', 'q', ?, ?, ?, ?)`,
        [idx, parent, san, isUser, main, trained, decided],
      );
    }
    return driver;
  }

  it('the chosen move stays chosen and trained, a set-aside move and the moves below it are not trained, no question is left open', async () => {
    const db = await oldDb();
    await migrate(db);
    const v = await db.select<{ value: string }>(`SELECT value FROM meta WHERE key = 'schema_version'`);
    expect(v[0]!.value).toBe(String(MIGRATIONS.length));
    const rows = await db.select<{ idx: number; main: number; trained: number; decided: number }>(
      `SELECT idx, main, trained, decided FROM move_node WHERE user_opening_id = 1 ORDER BY idx`,
    );
    expect(rows).toEqual([
      { idx: 1, main: 1, trained: 1, decided: 1 }, // Bc4: chosen
      { idx: 2, main: 0, trained: 0, decided: 1 }, // Bb5: set aside
      { idx: 3, main: 0, trained: 0, decided: 0 }, // Black's move: not a user move, left alone
      { idx: 4, main: 1, trained: 0, decided: 1 }, // Ba4: chosen, but below the set-aside Bb5
    ]);
  });
});

describe('learn lines', () => {
  it('a line that hangs below a set-aside move is not learned; the rest keep their numbering', () => {
    const tree = treeFromPgn(PGN, 'white')!;
    const all = buildLines(tree);
    expect(all).toHaveLength(2); // the Bc4 line and the Bb5 line
    const { tree: next } = chooseMove(tree, findConflicts(tree)[0]!.key, 'f1c4');
    const kept = buildLines(next, trainableNodeIds(next));
    expect(kept).toHaveLength(1);
    expect(kept[0]!.nodes.map((id) => next.nodes[id]!.san)).toEqual(['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5', 'c3']);
  });
});
