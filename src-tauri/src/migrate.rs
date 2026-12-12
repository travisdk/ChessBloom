//! The app was renamed, and the identifier with it. A new identifier means new folders on disk, so without this the
//! app would start empty: no repertoire, no training history, no games, no settings. At the first start the content of
//! the old folders is copied to the new ones. The old folders are never changed or removed; they are the user's backup.
//!
//! This runs as the first plugin, before the window, the database and the other plugins have touched the new folders.
//! The old names below are the only places where the previous name of the app may still appear.

use crate::backup::DATA_FILE;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use tauri::plugin::TauriPlugin;
use tauri::{Manager, Runtime};

/// The Tauri identifier before the rename: the data of everyone who used the app then is in folders with this name.
pub const OLD_IDENTIFIER: &str = "org.zugwerk.app";
/// The name of the database file before the rename, inside the old config folder.
pub const OLD_DATA_FILE: &str = "zugwerk.db";
/// The keychain service the Lichess login was saved under before the rename.
pub const OLD_KEYCHAIN_SERVICE: &str = "org.zugwerk.app";
/// Backups made before the rename start with this; they can still be restored.
pub const OLD_BACKUP_PREFIX: &str = "Zugwerk-backup-";

/// Written in the new config folder once the migration has run, with a note of what it did.
const MARKER: &str = "data-migration-done.txt";

pub struct Folder {
    pub old: PathBuf,
    pub new: PathBuf,
    /// Data the user would miss. If it cannot be copied, the app does not start (and tries again next time).
    pub essential: bool,
}

/// Does the folder hold any file? Empty sub-folders do not count: nothing would be lost by replacing them.
fn has_files(dir: &Path) -> io::Result<bool> {
    if !dir.exists() {
        return Ok(false);
    }
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        if !entry.file_type()?.is_dir() || has_files(&entry.path())? {
            return Ok(true);
        }
    }
    Ok(false)
}

fn copy_tree(from: &Path, to: &Path) -> io::Result<()> {
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let target = to.join(entry.file_name());
        let kind = entry.file_type()?;
        if kind.is_dir() {
            copy_tree(&entry.path(), &target)?;
        } else if kind.is_file() {
            fs::copy(entry.path(), &target)?;
        } else if kind.is_symlink() {
            #[cfg(unix)]
            std::os::unix::fs::symlink(fs::read_link(entry.path())?, &target)?;
        }
    }
    Ok(())
}

/// Copies into a folder beside the new one and renames it into place, so the new folder is either complete or not there.
fn copy_folder(old: &Path, new: &Path) -> io::Result<()> {
    let mut name = new.file_name().unwrap_or_default().to_os_string();
    name.push(".migrating");
    let staging = new.with_file_name(name);
    if staging.exists() {
        fs::remove_dir_all(&staging)?;
    }
    copy_tree(old, &staging)?;
    // the database and its write-ahead files get the new name
    for suffix in ["", "-wal", "-shm", "-journal"] {
        let file = staging.join(format!("{OLD_DATA_FILE}{suffix}"));
        if file.exists() {
            fs::rename(&file, staging.join(format!("{DATA_FILE}{suffix}")))?;
        }
    }
    if new.exists() {
        fs::remove_dir_all(new)?; // only empty folders are in it
    }
    fs::rename(&staging, new)
}

/// Runs the migration once. Returns what happened, line by line; nothing when it has run before.
pub fn migrate(folders: &[Folder], marker_dir: &Path) -> Result<Vec<String>, String> {
    let marker = marker_dir.join(MARKER);
    if marker.exists() {
        return Ok(vec![]);
    }
    let mut log = Vec::new();
    let mut done: Vec<&Path> = Vec::new();
    for folder in folders {
        // on some systems two kinds of folder are the same one
        if done.contains(&folder.new.as_path()) {
            continue;
        }
        done.push(&folder.new);
        let (old, new) = (&folder.old, &folder.new);
        let result = (|| -> io::Result<String> {
            if !old.is_dir() {
                return Ok(format!("nothing to copy: {} does not exist", old.display()));
            }
            if has_files(new)? {
                return Ok(format!("left as it is: {} already has data", new.display()));
            }
            copy_folder(old, new)?;
            Ok(format!("copied {} to {}", old.display(), new.display()))
        })();
        match result {
            Ok(line) => log.push(line),
            Err(e) => {
                let line = format!("could not copy {} to {}: {e}", old.display(), new.display());
                if folder.essential {
                    return Err(line);
                }
                log.push(line);
            }
        }
    }
    fs::create_dir_all(marker_dir)
        .and_then(|()| fs::write(&marker, log.join("\n") + "\n"))
        .map_err(|e| format!("could not write {}: {e}", marker.display()))?;
    Ok(log)
}

/// The old folder stands beside the new one and is named after the old identifier.
fn folder(new: tauri::Result<PathBuf>, essential: bool) -> Option<Folder> {
    let new = new.ok()?;
    let old = new.parent()?.join(OLD_IDENTIFIER);
    Some(Folder { old, new, essential })
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    tauri::plugin::Builder::<R>::new("data-migration")
        .setup(|app, _| {
            let paths = app.path();
            let config = paths.app_config_dir()?;
            let folders: Vec<Folder> = [
                folder(paths.app_config_dir(), true),
                folder(paths.app_data_dir(), true),
                folder(paths.app_local_data_dir(), true),
                folder(paths.app_cache_dir(), false),
            ]
            .into_iter()
            .flatten()
            .collect();
            match migrate(&folders, &config) {
                Ok(log) => {
                    for line in log {
                        println!("Data migration: {line}");
                    }
                    Ok(())
                }
                Err(e) => {
                    // starting with empty folders would look like lost data, so the app stops instead
                    eprintln!("Data migration failed: {e}");
                    Err(e.into())
                }
            }
        })
        .build()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("chessbloom-migrate-test-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    fn write(path: &Path, content: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, content).unwrap();
    }

    fn read(path: &Path) -> String {
        fs::read_to_string(path).unwrap()
    }

    /// The config and data folders under `root`, old and new.
    fn folders(root: &Path) -> Vec<Folder> {
        ["config", "data"]
            .iter()
            .map(|kind| Folder { old: root.join(kind).join(OLD_IDENTIFIER), new: root.join(kind).join("new"), essential: true })
            .collect()
    }

    fn old_data(root: &Path) {
        write(&root.join("config").join(OLD_IDENTIFIER).join(OLD_DATA_FILE), "repertoire");
        write(&root.join("config").join(OLD_IDENTIFIER).join(format!("{OLD_DATA_FILE}-wal")), "latest");
        write(&root.join("data").join(OLD_IDENTIFIER).join("storage/a/origin"), "web");
    }

    #[test]
    fn copies_everything_when_only_the_old_folders_exist() {
        let root = temp("copy");
        old_data(&root);
        fs::create_dir_all(root.join("data/new/empty")).unwrap(); // an empty folder is not data
        let log = migrate(&folders(&root), &root.join("config/new")).unwrap();
        assert_eq!(log.len(), 2);
        assert_eq!(read(&root.join("config/new").join(DATA_FILE)), "repertoire");
        assert_eq!(read(&root.join("config/new").join(format!("{DATA_FILE}-wal"))), "latest");
        assert!(!root.join("config/new").join(OLD_DATA_FILE).exists());
        assert_eq!(read(&root.join("data/new/storage/a/origin")), "web");
        // the old folders are exactly as before
        assert_eq!(read(&root.join("config").join(OLD_IDENTIFIER).join(OLD_DATA_FILE)), "repertoire");
        assert_eq!(read(&root.join("data").join(OLD_IDENTIFIER).join("storage/a/origin")), "web");
        assert!(root.join("config/new").join(MARKER).is_file());
    }

    #[test]
    fn does_not_touch_new_folders_that_already_have_data() {
        let root = temp("has-data");
        old_data(&root);
        write(&root.join("config/new").join(DATA_FILE), "newer");
        write(&root.join("data/new/storage/b"), "newer");
        migrate(&folders(&root), &root.join("config/new")).unwrap();
        assert_eq!(read(&root.join("config/new").join(DATA_FILE)), "newer");
        assert!(!root.join("data/new/storage/a").exists());
    }

    #[test]
    fn does_nothing_when_there_is_nothing_old() {
        let root = temp("nothing");
        let log = migrate(&folders(&root), &root.join("config/new")).unwrap();
        assert!(log.iter().all(|l| l.starts_with("nothing to copy")));
        assert!(!root.join("data/new").exists());
        assert!(!root.join("config/new").join(DATA_FILE).exists());
    }

    #[test]
    fn the_marker_stops_a_second_run() {
        let root = temp("marker");
        old_data(&root);
        migrate(&folders(&root), &root.join("config/new")).unwrap();
        fs::remove_file(root.join("config/new").join(DATA_FILE)).unwrap();
        fs::remove_dir_all(root.join("data/new")).unwrap();
        assert!(migrate(&folders(&root), &root.join("config/new")).unwrap().is_empty());
        assert!(!root.join("config/new").join(DATA_FILE).exists());
        assert!(!root.join("data/new").exists());
    }

    #[test]
    fn a_failed_copy_of_data_is_an_error_and_is_tried_again() {
        let root = temp("failure");
        old_data(&root);
        write(&root.join("blocked"), "a file where a folder should be");
        let broken = vec![Folder { old: root.join("config").join(OLD_IDENTIFIER), new: root.join("blocked/new"), essential: true }];
        assert!(migrate(&broken, &root.join("config/new")).is_err());
        assert!(!root.join("config/new").join(MARKER).exists());
    }
}
