import type { SqlDriver, SqlValue } from './driver';

export const isTauri = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

/** Production driver: Tauri's official SQL plugin (SQLite file in the app data folder). */
export async function openTauriDriver(): Promise<SqlDriver> {
  const { default: Database } = await import('@tauri-apps/plugin-sql');
  const db = await Database.load('sqlite:chessbloom.db');
  return {
    async execute(sql, params = []) {
      const r = await db.execute(sql, params);
      return { rowsAffected: r.rowsAffected, lastInsertId: r.lastInsertId };
    },
    async select<T>(sql: string, params: SqlValue[] = []) {
      return (await db.select<T[]>(sql, params)) as T[];
    },
  };
}

/**
 * Browser-only driver (sql.js, in memory with best-effort persistence in localStorage).
 * Used for `pnpm dev` in a plain browser and for Playwright; the desktop app never uses it.
 */
export async function openBrowserDriver(persistKey = 'chessbloom-db'): Promise<SqlDriver> {
  const initSqlJs = (await import('sql.js')).default;
  const wasm = (await import('sql.js/dist/sql-wasm.wasm?url')).default;
  const SQL = await initSqlJs({ locateFile: () => wasm });
  let saved: Uint8Array | undefined;
  try {
    const b64 = localStorage.getItem(persistKey);
    if (b64) saved = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  } catch {
    /* ignore */
  }
  const db = new SQL.Database(saved);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const persist = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      try {
        const bytes = db.export();
        let bin = '';
        for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        localStorage.setItem(persistKey, btoa(bin));
      } catch {
        /* quota exceeded: keep working in memory */
      }
    }, 500);
  };
  return {
    async execute(sql, params = []) {
      db.run(sql, params);
      const rowsAffected = db.getRowsModified();
      const id = db.exec('SELECT last_insert_rowid()')[0]?.values[0]?.[0];
      persist();
      return { rowsAffected, lastInsertId: typeof id === 'number' ? id : undefined };
    },
    async select<T>(sql: string, params: SqlValue[] = []) {
      const stmt = db.prepare(sql);
      stmt.bind(params);
      const out: T[] = [];
      while (stmt.step()) out.push(stmt.getAsObject() as T);
      stmt.free();
      return out;
    },
  };
}

export async function openDriver(): Promise<SqlDriver> {
  return isTauri() ? openTauriDriver() : openBrowserDriver();
}
