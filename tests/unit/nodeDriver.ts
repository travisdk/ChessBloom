import { DatabaseSync } from 'node:sqlite';
import type { SqlDriver, SqlValue } from '../../src/data/driver';
import { migrate } from '../../src/data/schema';

export async function memoryDb(): Promise<SqlDriver> {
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
  await migrate(driver);
  return driver;
}
