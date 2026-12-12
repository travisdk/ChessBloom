import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import type { SqlDriver, SqlValue } from '../../src/data/driver';
import { Repos } from '../../src/data/repositories';
import { MIGRATIONS, migrate } from '../../src/data/schema';
import { memoryDb } from './nodeDriver';

const NOW = new Date('2026-03-10T10:00:00').getTime();
let repos: Repos;
beforeEach(async () => {
  repos = new Repos(await memoryDb());
});

const base = { level: 800, color: 'white' as const, result: '*' as const, reason: '', opening: '', hints: 0, pgn: '[Event "x"]\n\n*' };

describe('saved games', () => {
  it('saves a game while it is played and updates the same row', async () => {
    const id = await repos.games.save({ ...base, playedAt: NOW, status: 'ongoing', ucis: ['e2e4'] }, NOW);
    const again = await repos.games.save({ ...base, id, playedAt: NOW, status: 'ongoing', ucis: ['e2e4', 'e7e5'], opening: 'King Pawn', eco: 'C20' }, NOW + 5000);
    expect(again).toBe(id);
    const row = (await repos.games.get(id))!;
    expect(row.ucis).toEqual(['e2e4', 'e7e5']);
    expect(row.plies).toBe(2);
    expect(row.opening).toBe('King Pawn');
    expect(row.eco).toBe('C20');
    expect(row.status).toBe('ongoing');
    expect(row.updatedAt).toBe(NOW + 5000);
    expect(row.playedAt).toBe(NOW); // the start date is kept
    expect(await repos.games.list()).toHaveLength(1);
  });

  it('keeps the repertoire departure and the end of a finished game', async () => {
    const id = await repos.games.save({ ...base, playedAt: NOW, status: 'ongoing', ucis: ['e2e4'], deviationPly: 3 }, NOW);
    await repos.games.save({ ...base, id, playedAt: NOW, result: '0-1', reason: 'checkmate', status: 'finished', ucis: ['e2e4', 'e7e5', 'g1f3'], deviationPly: 3 }, NOW + 1);
    const row = (await repos.games.get(id))!;
    expect(row.status).toBe('finished');
    expect(row.result).toBe('0-1');
    expect(row.reason).toBe('checkmate');
    expect(row.deviationPly).toBe(3);
  });

  it('adds games with the old fields (add) as finished free games from the standard start', async () => {
    const id = await repos.games.add({ ...base, result: '1-0', reason: 'resigned', playedAt: NOW, hints: 2 });
    const row = (await repos.games.get(id))!;
    expect(row.status).toBe('finished');
    expect(row.gameType).toBe('free');
    expect(row.hints).toBe(2);
    expect(row.deviationPly).toBeNull();
    expect(row.startFen).toBe('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
  });

  it('lists the newest first and removes a game', async () => {
    const a = await repos.games.add({ ...base, playedAt: NOW - 1000, result: '1-0', reason: 'checkmate' });
    const b = await repos.games.add({ ...base, playedAt: NOW, result: '0-1', reason: 'resigned' });
    expect((await repos.games.list()).map((g) => g.id)).toEqual([b, a]);
    await repos.games.remove(a);
    expect((await repos.games.list()).map((g) => g.id)).toEqual([b]);
    expect(await repos.games.get(a)).toBeUndefined();
  });

  it('stores many games and reads them all back', async () => {
    for (let i = 0; i < 300; i++) await repos.games.add({ ...base, playedAt: NOW + i, result: '1/2-1/2', reason: 'agreed' });
    const rows = await repos.games.list();
    expect(rows).toHaveLength(300);
    expect(rows[0]!.playedAt).toBe(NOW + 299);
  });

  it('ignores a game that no longer exists when updating', async () => {
    const id = await repos.games.save({ ...base, id: 999, playedAt: NOW, status: 'ongoing', ucis: [] }, NOW);
    expect(id).not.toBe(999);
    expect(await repos.games.get(999)).toBeUndefined();
  });
});

/** A database as it was before migration 8 (the played games of an existing user are kept). */
async function oldDb(): Promise<{ driver: SqlDriver; raw: DatabaseSync }> {
  const raw = new DatabaseSync(':memory:');
  const driver: SqlDriver = {
    async execute(sql, params: SqlValue[] = []) {
      const r = raw.prepare(sql).run(...params);
      return { rowsAffected: Number(r.changes), lastInsertId: Number(r.lastInsertRowid) };
    },
    async select<T>(sql: string, params: SqlValue[] = []) {
      return raw.prepare(sql).all(...params) as T[];
    },
  };
  for (let v = 0; v < 7; v++) {
    for (const sql of MIGRATIONS[v]!) await driver.execute(sql);
    await driver.execute(`CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
    await driver.execute(`INSERT INTO meta (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [String(v + 1)]);
  }
  return { driver, raw };
}

describe('migration 8 on an existing database', () => {
  it('keeps old games and gives them defaults', async () => {
    const { driver } = await oldDb();
    await driver.execute(
      `INSERT INTO played_game (played_at, level, color, result, reason, opening, hints, pgn) VALUES (?, 1000, 'white', '1-0', 'checkmate', 'Italian Game', 1, '1. e4 e5 *')`,
      [NOW],
    );
    await migrate(driver);
    const old = new Repos(driver);
    const [row] = await old.games.list();
    expect(row!.opening).toBe('Italian Game');
    expect(row!.result).toBe('1-0');
    expect(row!.status).toBe('finished');
    expect(row!.gameType).toBe('free');
    expect(row!.updatedAt).toBe(NOW);
    expect(row!.deviationPly).toBeNull();
    expect(row!.ucis).toEqual([]);
    const v = await driver.select<{ value: string }>(`SELECT value FROM meta WHERE key='schema_version'`);
    expect(v[0]!.value).toBe(String(MIGRATIONS.length));
  });
});
