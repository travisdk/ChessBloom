import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, describe, expect, it } from 'vitest';
import { backupFileName, backupPath, backupSize, writeBackup } from '../../src/data/backup';
import { Repos } from '../../src/data/repositories';
import { memoryDb } from './nodeDriver';

const dir = mkdtempSync(join(tmpdir(), 'chessbloom-backup-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('backup file names', () => {
  it('carry the date and the minute, padded, so they sort in time order', () => {
    expect(backupFileName(new Date(2026, 0, 5, 7, 3))).toBe('chessbloom-backup-2026-01-05-0703.db');
    expect(backupFileName(new Date(2026, 11, 11, 22, 15))).toBe('chessbloom-backup-2026-12-11-2215.db');
  });
  it('are joined to the folder with its own separator, with or without a trailing one', () => {
    const d = new Date(2026, 11, 11, 22, 15);
    expect(backupPath('/home/a/Dokumenter', d)).toBe('/home/a/Dokumenter/chessbloom-backup-2026-12-11-2215.db');
    expect(backupPath('/home/a/Dokumenter/', d)).toBe('/home/a/Dokumenter/chessbloom-backup-2026-12-11-2215.db');
    expect(backupPath('C:\\Users\\a\\Documents', d)).toBe('C:\\Users\\a\\Documents\\chessbloom-backup-2026-12-11-2215.db');
  });
});

describe('the name of a safety copy and the size shown', () => {
  it('a tag goes before the extension, and still starts like every backup so the list finds it', () => {
    const name = backupFileName(new Date(2026, 11, 11, 22, 15), 'before-restore');
    expect(name).toBe('chessbloom-backup-2026-12-11-2215-before-restore.db');
    expect(name.startsWith('chessbloom-backup-') && name.endsWith('.db')).toBe(true);
    expect(backupPath('/d', new Date(2026, 11, 11, 22, 15), 'before-restore')).toBe('/d/' + name);
  });
  it('sizes are KB below a megabyte and MB above', () => {
    expect(backupSize(100)).toBe('1 KB');
    expect(backupSize(850 * 1024)).toBe('850 KB');
    expect(backupSize(12.34 * 1024 * 1024)).toBe('12.3 MB');
  });
});

describe('a backup of all the data', () => {
  it('holds everything that was saved, and reads back the same', async () => {
    const db = await memoryDb();
    const repos = new Repos(db);
    await repos.settings.set('language', 'da');
    await repos.authors.follow('someone', 1);
    const import1 = await repos.library.startImport('club', 1);
    await repos.library.addGames(import1, [{ white: 'A', black: 'B', result: '1-0', year: 2024, opening: 'Italian', pgn: '1. e4 e5 *', positions: ['k1', 'k2'] }]);
    await repos.library.finishImport(import1);

    const path = join(dir, backupFileName(new Date(2026, 11, 11, 22, 15)));
    await writeBackup(db, path);
    expect(existsSync(path)).toBe(true);

    const copy = new DatabaseSync(path, { readOnly: true });
    const count = (table: string) => Number((copy.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n);
    for (const table of ['settings', 'followed_author', 'pgn_import', 'pgn_game', 'pgn_position']) {
      const original = await db.select<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`);
      expect(count(table), table).toBe(Number(original[0]!.n));
    }
    expect(count('pgn_game')).toBe(1);
    expect(count('pgn_position')).toBe(2);
    expect((copy.prepare('SELECT value FROM meta WHERE key = ?').get('schema_version') as { value: string }).value).toBeDefined();
    copy.close();
  });

  it('never overwrites an older backup', async () => {
    const db = await memoryDb();
    const path = join(dir, 'twice.db');
    await writeBackup(db, path);
    await expect(writeBackup(db, path)).rejects.toThrow();
  });
});
