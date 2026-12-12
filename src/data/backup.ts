import type { SqlDriver } from './driver';

/** The name of a backup file: sorts by time, and never clashes with an earlier one made in another minute. */
export function backupFileName(now: Date, tag = ''): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `chessbloom-backup-${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${tag ? `-${tag}` : ''}.db`;
}

/** The folder and the file name joined with the separator the folder already uses. */
export function backupPath(folder: string, now: Date, tag = ''): string {
  const sep = folder.includes('\\') && !folder.includes('/') ? '\\' : '/';
  return `${folder.replace(/[\\/]+$/, '')}${sep}${backupFileName(now, tag)}`;
}

/**
 * Writes a complete, consistent copy of everything the app has saved to `path`. SQLite makes the copy itself, so it is
 * correct even while the app is open and writing. The file must not exist: an older backup is never overwritten.
 */
export async function writeBackup(db: SqlDriver, path: string): Promise<void> {
  await db.execute('VACUUM INTO ?', [path]);
}

/** A backup found in the Documents folder, as the desktop side lists it. */
export interface BackupInfo {
  name: string;
  size: number;
  /** Seconds since 1970. */
  modified: number;
}

/** "12.3 MB", "850 KB": the size of a backup for people. */
export function backupSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
