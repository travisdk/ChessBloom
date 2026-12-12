//! Backups of the app's data, as plain SQLite files in the user's Documents folder (made by the page, with
//! `VACUUM INTO`), and restoring one of them.
//!
//! A running app cannot swap its own data file, so a restore is done in two steps: `stage_restore` copies the chosen
//! backup next to the data file, and the next start of the app (`apply_pending_restore`, before the page opens the
//! data) puts it in place. Either the whole backup is in place or nothing has changed; there is no half restore.

use crate::migrate::OLD_BACKUP_PREFIX;
use serde::Serialize;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use tauri::Manager;

/// The data file inside the app's config folder (the SQL plugin puts `sqlite:chessbloom.db` there).
pub const DATA_FILE: &str = "chessbloom.db";
/// The chosen backup, waiting for the next start.
const PENDING_FILE: &str = "restore-pending.db";
/// Every backup file starts with this.
const SQLITE_MAGIC: &[u8; 16] = b"SQLite format 3\0";

#[derive(Serialize, Debug, PartialEq)]
pub struct BackupInfo {
    pub name: String,
    pub size: u64,
    /// Seconds since 1970, when the file was last written.
    pub modified: u64,
}

/// A backup name is a plain file name made by the app: no folders, no `..`.
pub fn valid_backup_name(name: &str) -> bool {
    (name.starts_with("chessbloom-backup-") || name.starts_with(OLD_BACKUP_PREFIX))
        && name.ends_with(".db")
        && !name.contains('/')
        && !name.contains('\\')
        && !name.contains("..")
        && !name.contains('\0')
}

fn is_sqlite_file(path: &Path) -> bool {
    let mut head = [0u8; 16];
    fs::File::open(path).and_then(|mut f| f.read_exact(&mut head)).is_ok() && &head == SQLITE_MAGIC
}

/// The backups in `folder`, newest first. Files that are not SQLite files are left out.
pub fn list_in(folder: &Path) -> Vec<BackupInfo> {
    let Ok(entries) = fs::read_dir(folder) else { return vec![] };
    let mut found: Vec<BackupInfo> = entries
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().into_string().ok()?;
            if !valid_backup_name(&name) {
                return None;
            }
            let meta = e.metadata().ok()?;
            if !meta.is_file() || !is_sqlite_file(&e.path()) {
                return None;
            }
            let modified = meta.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_secs();
            Some(BackupInfo { name, size: meta.len(), modified })
        })
        .collect();
    found.sort_by(|a, b| b.modified.cmp(&a.modified).then(b.name.cmp(&a.name)));
    found
}

/// Copies the chosen backup to `<config>/restore-pending.db`. The copy is made under another name and renamed, so a
/// stop halfway never leaves a broken pending file.
pub fn stage_in(folder: &Path, config: &Path, name: &str) -> Result<(), String> {
    if !valid_backup_name(name) {
        return Err("not a backup file name".into());
    }
    let source = folder.join(name);
    if !is_sqlite_file(&source) {
        return Err("not a backup file".into());
    }
    fs::create_dir_all(config).map_err(|e| e.to_string())?;
    let partial = config.join("restore-pending.partial");
    fs::copy(&source, &partial).map_err(|e| e.to_string())?;
    fs::rename(&partial, config.join(PENDING_FILE)).map_err(|e| {
        let _ = fs::remove_file(&partial);
        e.to_string()
    })
}

/// If a restore is waiting, puts it in place of the data file. Returns whether it did.
pub fn apply_pending_in(config: &Path) -> std::io::Result<bool> {
    let pending = config.join(PENDING_FILE);
    if !pending.is_file() {
        return Ok(false);
    }
    // the old write-ahead files belong to the old data and must not be mixed with the restored file
    for ext in ["-wal", "-shm", "-journal"] {
        let _ = fs::remove_file(config.join(format!("{DATA_FILE}{ext}")));
    }
    fs::rename(&pending, config.join(DATA_FILE))?;
    Ok(true)
}

/// Runs at start, before the page opens the data.
pub fn apply_pending_restore(app: &tauri::App) {
    if let Ok(config) = app.path().app_config_dir() {
        match apply_pending_in(&config) {
            Ok(true) => println!("Restored the data from a backup."),
            Ok(false) => {}
            Err(e) => eprintln!("Could not restore the backup: {e}"),
        }
    }
}

fn backup_folder(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path().document_dir().or_else(|_| app.path().home_dir()).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_backups(app: tauri::AppHandle) -> Vec<BackupInfo> {
    backup_folder(&app).map(|f| list_in(&f)).unwrap_or_default()
}

#[tauri::command]
pub fn stage_restore(app: tauri::AppHandle, name: String) -> Result<(), String> {
    let config = app.path().app_config_dir().map_err(|e| e.to_string())?;
    stage_in(&backup_folder(&app)?, &config, &name)
}

#[tauri::command]
pub fn restart_app(app: tauri::AppHandle) {
    app.restart();
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("chessbloom-backup-test-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }
    fn sqlite_file(path: &Path, tail: &[u8]) {
        let mut bytes = SQLITE_MAGIC.to_vec();
        bytes.extend_from_slice(tail);
        fs::write(path, bytes).unwrap();
    }

    #[test]
    fn only_names_made_by_the_app_are_accepted() {
        assert!(valid_backup_name(&format!("{OLD_BACKUP_PREFIX}2026-12-11-2215.db")));
        assert!(valid_backup_name("chessbloom-backup-2026-12-11-2215.db"));
        assert!(!valid_backup_name("../chessbloom-backup-1.db"));
        assert!(!valid_backup_name("chessbloom-backup-../../x.db"));
        assert!(!valid_backup_name("sub/chessbloom-backup-1.db"));
        assert!(!valid_backup_name("chessbloom-backup-1.db\\x"));
        assert!(!valid_backup_name("other.db"));
        assert!(!valid_backup_name("chessbloom-backup-1.txt"));
    }

    #[test]
    fn lists_real_backups_and_leaves_other_files_out() {
        let d = temp("list");
        sqlite_file(&d.join("chessbloom-backup-2026-12-11-2215.db"), b"x");
        fs::write(d.join("chessbloom-backup-2026-12-11-2216.db"), b"not sqlite at all, long enough").unwrap();
        fs::write(d.join("notes.txt"), b"hello").unwrap();
        fs::create_dir(d.join("chessbloom-backup-dir.db")).unwrap();
        let found = list_in(&d);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].name, "chessbloom-backup-2026-12-11-2215.db");
        assert_eq!(found[0].size, 17);
        assert!(list_in(&d.join("missing")).is_empty());
    }

    #[test]
    fn a_staged_backup_replaces_the_data_at_the_next_start_and_nothing_before() {
        let docs = temp("docs");
        let config = temp("config");
        sqlite_file(&docs.join("chessbloom-backup-2026-12-11-2215.db"), b"backup");
        sqlite_file(&config.join(DATA_FILE), b"current");
        fs::write(config.join("chessbloom.db-wal"), b"old wal").unwrap();
        fs::write(config.join("chessbloom.db-shm"), b"old shm").unwrap();

        stage_in(&docs, &config, "chessbloom-backup-2026-12-11-2215.db").unwrap();
        // staged only: the data in use is untouched
        assert!(fs::read(config.join(DATA_FILE)).unwrap().ends_with(b"current"));
        assert!(config.join(PENDING_FILE).is_file());

        assert!(apply_pending_in(&config).unwrap());
        assert!(fs::read(config.join(DATA_FILE)).unwrap().ends_with(b"backup"));
        assert!(!config.join("chessbloom.db-wal").exists());
        assert!(!config.join("chessbloom.db-shm").exists());
        assert!(!config.join(PENDING_FILE).exists());
        // the backup file itself stays where it is
        assert!(docs.join("chessbloom-backup-2026-12-11-2215.db").is_file());
        // and the next start has nothing to do
        assert!(!apply_pending_in(&config).unwrap());
    }

    #[test]
    fn a_bad_choice_stages_nothing() {
        let docs = temp("bad-docs");
        let config = temp("bad-config");
        fs::write(docs.join("chessbloom-backup-1.db"), b"this is not a SQLite file, only text").unwrap();
        assert!(stage_in(&docs, &config, "chessbloom-backup-1.db").is_err());
        assert!(stage_in(&docs, &config, "../x.db").is_err());
        assert!(stage_in(&docs, &config, "chessbloom-backup-9.db").is_err());
        assert!(!config.join(PENDING_FILE).exists());
        assert!(!apply_pending_in(&config).unwrap());
    }
}
