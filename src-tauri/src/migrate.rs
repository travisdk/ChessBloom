//! The app has had two names before RepMaster, and the Tauri identifier changed with each of them. A new identifier
//! means new folders on disk, so without this the app would start empty: no repertoire, no training history, no games,
//! no settings. At the first start the content of one of the old folders is copied to the new ones. The old folders are
//! never changed or removed; they are the user's backup.
//!
//! This runs as the first plugin, before the window, the database and the other plugins have touched the new folders.
//! The old names below are the only places where the earlier names of the app may still appear.

use crate::backup::DATA_FILE;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::plugin::TauriPlugin;
use tauri::{Manager, Runtime};

/// The Tauri identifiers used before RepMaster, newest first. Each one's folders stand beside the new folders.
/// `dk.henrikjuhl.chessbloom` is the name from the ChessBloom days. `dk.henrikjuhl.zugwerk` and `org.zugwerk.app` are
/// from the ZugWerk days (`org.zugwerk.app` was the first one).
pub const OLD_IDENTIFIERS: [&str; 3] = ["dk.henrikjuhl.chessbloom", "dk.henrikjuhl.zugwerk", "org.zugwerk.app"];
/// The database file names used before, inside the config folder. `chessbloom.db` is from the ChessBloom days, and
/// `zugwerk.db` from the ZugWerk days.
pub const OLD_DATA_FILES: [&str; 2] = ["chessbloom.db", "zugwerk.db"];
/// The keychain services the Lichess login was saved under before. The services had the same names as the identifiers,
/// so the list is the same, newest first.
pub const OLD_KEYCHAIN_SERVICES: [&str; 3] = OLD_IDENTIFIERS;
/// Backups made before the rename start with one of these; they can still be restored. Newest first.
pub const OLD_BACKUP_PREFIXES: [&str; 2] = ["chessbloom-backup-", "Zugwerk-backup-"];

/// Written in the new config folder once the migration has run, with a note of what it did.
const MARKER: &str = "data-migration-done.txt";

/// A folder of the app under its new name, and whether losing its data would be serious.
pub struct Target {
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

/// The old database file in `dir` that was written last, and when.
fn newest_db(dir: &Path) -> Option<(&'static str, SystemTime)> {
    let mut best: Option<(&'static str, SystemTime)> = None;
    for name in OLD_DATA_FILES {
        let Ok(time) = fs::metadata(dir.join(name)).and_then(|m| m.modified()) else { continue };
        if best.is_none_or(|(_, t)| time > t) {
            best = Some((name, time));
        }
    }
    best
}

/// The old identifier whose database was written last: the data the user used most recently.
fn newest_source(config_root: &Path) -> Option<(&'static str, SystemTime)> {
    let mut best: Option<(&'static str, SystemTime)> = None;
    for id in OLD_IDENTIFIERS {
        let Some((_, time)) = newest_db(&config_root.join(id)) else { continue };
        if best.is_none_or(|(_, t)| time > t) {
            best = Some((id, time));
        }
    }
    best
}

/// Copies into a folder beside the new one and renames it into place, so the new folder is either complete or not there.
/// The old database file `db` gets the new file name.
fn copy_folder(old: &Path, new: &Path, db: Option<&str>) -> io::Result<()> {
    let mut name = new.file_name().unwrap_or_default().to_os_string();
    name.push(".migrating");
    let staging = new.with_file_name(name);
    if staging.exists() {
        fs::remove_dir_all(&staging)?;
    }
    copy_tree(old, &staging)?;
    if let Some(db) = db {
        // the database and its write-ahead files get the new name
        for suffix in ["", "-wal", "-shm", "-journal"] {
            let file = staging.join(format!("{db}{suffix}"));
            if file.exists() {
                fs::rename(&file, staging.join(format!("{DATA_FILE}{suffix}")))?;
            }
        }
    }
    if new.exists() {
        fs::remove_dir_all(new)?; // only empty folders are in it
    }
    fs::rename(&staging, new)
}

/// Runs the migration once. Returns what happened, line by line; nothing when it has run before.
///
/// `marker_dir` is the new config folder. The old folders are found beside the new ones: for a target at
/// `<parent>/<new identifier>`, the old folder is `<parent>/<old identifier>`.
pub fn migrate(targets: &[Target], marker_dir: &Path) -> Result<Vec<String>, String> {
    let marker = marker_dir.join(MARKER);
    if marker.exists() {
        return Ok(vec![]);
    }
    let mut log = Vec::new();
    let source = marker_dir.parent().and_then(newest_source);
    match source {
        Some((id, time)) => {
            let secs = time.duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
            log.push(format!("copying from {id}: its database was written last (unix time {secs})"));
        }
        None => log.push("no data from an earlier name was found".to_string()),
    }
    if let Some((id, _)) = source {
        let mut done: Vec<&Path> = Vec::new();
        for target in targets {
            // on some systems two kinds of folder are the same one
            if done.contains(&target.new.as_path()) {
                continue;
            }
            done.push(&target.new);
            let new = &target.new;
            let Some(old) = new.parent().map(|parent| parent.join(id)) else { continue };
            let result = (|| -> io::Result<String> {
                if !old.is_dir() {
                    return Ok(format!("nothing to copy: {} does not exist", old.display()));
                }
                if has_files(new)? {
                    return Ok(format!("left as it is: {} already has data", new.display()));
                }
                copy_folder(&old, new, newest_db(&old).map(|(name, _)| name))?;
                Ok(format!("copied {} to {}", old.display(), new.display()))
            })();
            match result {
                Ok(line) => log.push(line),
                Err(e) => {
                    let line = format!("could not copy {} to {}: {e}", old.display(), new.display());
                    if target.essential {
                        return Err(line);
                    }
                    log.push(line);
                }
            }
        }
    }
    fs::create_dir_all(marker_dir)
        .and_then(|()| fs::write(&marker, log.join("\n") + "\n"))
        .map_err(|e| format!("could not write {}: {e}", marker.display()))?;
    Ok(log)
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    tauri::plugin::Builder::<R>::new("data-migration")
        .setup(|app, _| {
            let paths = app.path();
            let config = paths.app_config_dir()?;
            let targets: Vec<Target> = [
                (paths.app_config_dir(), true),
                (paths.app_data_dir(), true),
                (paths.app_local_data_dir(), true),
                (paths.app_cache_dir(), false),
            ]
            .into_iter()
            .filter_map(|(dir, essential)| Some(Target { new: dir.ok()?, essential }))
            .collect();
            match migrate(&targets, &config) {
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
    use std::time::Duration;

    const OLD_DB: &str = OLD_DATA_FILES[1]; // zugwerk.db
    const OLD_CB_DB: &str = OLD_DATA_FILES[0]; // chessbloom.db

    fn temp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("repmaster-migrate-test-{}-{name}", std::process::id()));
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

    /// Makes the file look written `seconds_ago` seconds ago.
    fn age(path: &Path, seconds_ago: u64) {
        let time = SystemTime::now() - Duration::from_secs(seconds_ago);
        fs::File::options().write(true).open(path).unwrap().set_modified(time).unwrap();
    }

    /// The config and data folders under `root`, new ones named "new".
    fn targets(root: &Path) -> Vec<Target> {
        ["config", "data"]
            .iter()
            .map(|kind| Target { new: root.join(kind).join("new"), essential: true })
            .collect()
    }

    /// An old folder with a database and one web-storage file, all under `root`.
    fn old_data(root: &Path, id: &str, db: &str, content: &str) {
        write(&root.join("config").join(id).join(db), content);
        write(&root.join("config").join(id).join(format!("{db}-wal")), "latest");
        write(&root.join("data").join(id).join("storage/a/origin"), content);
    }

    #[test]
    fn copies_everything_from_the_only_old_folder() {
        let root = temp("only-one");
        old_data(&root, OLD_IDENTIFIERS[2], OLD_DB, "repertoire");
        fs::create_dir_all(root.join("data/new/empty")).unwrap(); // an empty folder is not data
        let log = migrate(&targets(&root), &root.join("config/new")).unwrap();
        assert!(log.iter().any(|l| l.contains(OLD_IDENTIFIERS[2])));
        assert_eq!(read(&root.join("config/new").join(DATA_FILE)), "repertoire");
        assert_eq!(read(&root.join("config/new").join(format!("{DATA_FILE}-wal"))), "latest");
        assert!(!root.join("config/new").join(OLD_DB).exists());
        assert_eq!(read(&root.join("data/new/storage/a/origin")), "repertoire");
        // the old folder is exactly as before
        assert_eq!(read(&root.join("config").join(OLD_IDENTIFIERS[2]).join(OLD_DB)), "repertoire");
        assert_eq!(read(&root.join("data").join(OLD_IDENTIFIERS[2]).join("storage/a/origin")), "repertoire");
        assert!(root.join("config/new").join(MARKER).is_file());
    }

    #[test]
    fn copies_from_the_chessbloom_folder_when_that_is_the_only_one() {
        let root = temp("chessbloom-only");
        old_data(&root, OLD_IDENTIFIERS[0], OLD_CB_DB, "chessbloom data");
        migrate(&targets(&root), &root.join("config/new")).unwrap();
        assert_eq!(read(&root.join("config/new").join(DATA_FILE)), "chessbloom data");
        assert!(root.join("config").join(OLD_IDENTIFIERS[0]).join(OLD_CB_DB).is_file());
    }

    #[test]
    fn the_old_folder_with_the_newest_database_is_chosen() {
        // ZugWerk folder is newer than the ChessBloom folder
        let root = temp("newest-zugwerk");
        old_data(&root, OLD_IDENTIFIERS[0], OLD_CB_DB, "older chessbloom");
        old_data(&root, OLD_IDENTIFIERS[2], OLD_DB, "newer zugwerk");
        age(&root.join("config").join(OLD_IDENTIFIERS[0]).join(OLD_CB_DB), 86_400);
        age(&root.join("config").join(OLD_IDENTIFIERS[2]).join(OLD_DB), 60);
        migrate(&targets(&root), &root.join("config/new")).unwrap();
        assert_eq!(read(&root.join("config/new").join(DATA_FILE)), "newer zugwerk");
        assert_eq!(read(&root.join("data/new/storage/a/origin")), "newer zugwerk");

        // and the other way round: the ChessBloom folder is newer
        let root = temp("newest-chessbloom");
        old_data(&root, OLD_IDENTIFIERS[0], OLD_CB_DB, "newer chessbloom");
        old_data(&root, OLD_IDENTIFIERS[2], OLD_DB, "older zugwerk");
        age(&root.join("config").join(OLD_IDENTIFIERS[0]).join(OLD_CB_DB), 60);
        age(&root.join("config").join(OLD_IDENTIFIERS[2]).join(OLD_DB), 86_400);
        migrate(&targets(&root), &root.join("config/new")).unwrap();
        assert_eq!(read(&root.join("config/new").join(DATA_FILE)), "newer chessbloom");
    }

    #[test]
    fn does_not_touch_new_folders_that_already_have_data() {
        let root = temp("has-data");
        old_data(&root, OLD_IDENTIFIERS[2], OLD_DB, "old");
        write(&root.join("config/new").join(DATA_FILE), "newer");
        write(&root.join("data/new/storage/b"), "newer");
        migrate(&targets(&root), &root.join("config/new")).unwrap();
        assert_eq!(read(&root.join("config/new").join(DATA_FILE)), "newer");
        assert!(!root.join("data/new/storage/a").exists());
    }

    #[test]
    fn does_nothing_when_there_is_no_old_data() {
        let root = temp("nothing");
        let log = migrate(&targets(&root), &root.join("config/new")).unwrap();
        assert_eq!(log, vec!["no data from an earlier name was found".to_string()]);
        assert!(!root.join("data/new").exists());
        assert!(!root.join("config/new").join(DATA_FILE).exists());
        assert!(root.join("config/new").join(MARKER).is_file());
    }

    #[test]
    fn the_marker_stops_a_second_run() {
        let root = temp("marker");
        old_data(&root, OLD_IDENTIFIERS[0], OLD_CB_DB, "repertoire");
        migrate(&targets(&root), &root.join("config/new")).unwrap();
        fs::remove_file(root.join("config/new").join(DATA_FILE)).unwrap();
        fs::remove_dir_all(root.join("data/new")).unwrap();
        assert!(migrate(&targets(&root), &root.join("config/new")).unwrap().is_empty());
        assert!(!root.join("config/new").join(DATA_FILE).exists());
        assert!(!root.join("data/new").exists());
    }

    #[test]
    fn a_failed_copy_of_data_is_an_error_and_is_tried_again() {
        let root = temp("failure");
        old_data(&root, OLD_IDENTIFIERS[2], OLD_DB, "repertoire");
        // a file where the copy is staged makes the copy fail
        write(&root.join("config/new.migrating"), "in the way");
        let config = [Target { new: root.join("config/new"), essential: true }];
        assert!(migrate(&config, &root.join("config/new")).is_err());
        assert!(!root.join("config/new").join(MARKER).exists());
        fs::remove_file(root.join("config/new.migrating")).unwrap();
        assert!(migrate(&config, &root.join("config/new")).is_ok());
        assert_eq!(read(&root.join("config/new").join(DATA_FILE)), "repertoire");
    }
}
