//! Secrets in the operating system's keychain (Secret Service on Linux, Credential Manager on
//! Windows, Keychain on macOS). Errors are returned as plain strings so the UI can fall back to
//! local app data when no keychain is available.

use crate::migrate::OLD_KEYCHAIN_SERVICES;

const SERVICE: &str = "dk.henrikjuhl.repmaster";

fn entry_in(service: &str, key: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(service, key).map_err(|e| e.to_string())
}

fn entry(key: &str) -> Result<keyring::Entry, String> {
    entry_in(SERVICE, key)
}

/// The first of `services` (newest first) that has a secret under `read`'s key.
fn first_old(services: &[&str], read: impl Fn(&str) -> Option<String>) -> Option<String> {
    services.iter().find_map(|&service| read(service))
}

/// Moves a secret saved under an earlier name to the new name. The old ones are removed only when the new one is
/// saved. Any problem just means there is no secret: the user signs in again, without an error message.
fn adopt(read_old: impl FnOnce() -> Option<String>, save_new: impl FnOnce(&str) -> bool, delete_old: impl FnOnce()) -> Option<String> {
    let value = read_old()?;
    if !save_new(&value) {
        return None;
    }
    delete_old();
    Some(value)
}

/// Removes the secret under `key` from every earlier name.
fn delete_old(key: &str) {
    for service in OLD_KEYCHAIN_SERVICES {
        if let Ok(old) = entry_in(service, key) {
            let _ = old.delete_credential();
        }
    }
}

#[tauri::command]
pub fn secret_get(key: String) -> Result<Option<String>, String> {
    match entry(&key)?.get_password() {
        Ok(v) => Ok(Some(v)),
        Err(keyring::Error::NoEntry) => Ok(adopt(
            || first_old(&OLD_KEYCHAIN_SERVICES, |service| entry_in(service, &key).ok()?.get_password().ok()),
            |value| entry(&key).is_ok_and(|new| new.set_password(value).is_ok()),
            || delete_old(&key),
        )),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
pub fn secret_set(key: String, value: String) -> Result<(), String> {
    entry(&key)?.set_password(&value).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn secret_delete(key: String) -> Result<(), String> {
    delete_old(&key); // or signing out could bring an old login back
    match entry(&key)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Needs a running keychain (Secret Service), so it is opt-in: `cargo test -- --ignored`.
    #[test]
    #[ignore]
    fn keychain_roundtrip() {
        let key = "repmaster-test-roundtrip".to_string();
        secret_set(key.clone(), "v1".into()).unwrap();
        assert_eq!(secret_get(key.clone()).unwrap().as_deref(), Some("v1"));
        secret_delete(key.clone()).unwrap();
        assert_eq!(secret_get(key.clone()).unwrap(), None);
        secret_delete(key).unwrap();
    }

    #[test]
    fn an_old_secret_is_moved_and_removed() {
        let mut saved = None;
        let mut removed = false;
        let got = adopt(|| Some("token".into()), |v| { saved = Some(v.to_string()); true }, || removed = true);
        assert_eq!((got.as_deref(), saved.as_deref(), removed), (Some("token"), Some("token"), true));
    }

    #[test]
    fn the_newest_earlier_name_with_a_secret_is_the_one_used() {
        let stored = [("second", "older"), ("third", "oldest")];
        let read = |service: &str| stored.iter().find(|(s, _)| *s == service).map(|(_, v)| v.to_string());
        assert_eq!(first_old(&["first", "second", "third"], read).as_deref(), Some("older"));
        assert_eq!(first_old(&["third", "second"], read).as_deref(), Some("oldest"));
        assert_eq!(first_old(&["first"], read), None);
    }

    #[test]
    fn nothing_is_removed_when_there_is_no_old_secret_or_it_cannot_be_saved() {
        let mut removed = false;
        assert_eq!(adopt(|| None, |_| true, || removed = true), None);
        assert_eq!(adopt(|| Some("token".into()), |_| false, || removed = true), None);
        assert!(!removed);
    }

    /// The same move with the real keychain, under a key of its own. Opt-in like the round trip above.
    #[test]
    #[ignore]
    fn keychain_moves_an_old_secret() {
        let key = "repmaster-test-adopt".to_string();
        secret_delete(key.clone()).unwrap();
        entry_in(OLD_KEYCHAIN_SERVICES[0], &key).unwrap().set_password("v1").unwrap();
        assert_eq!(secret_get(key.clone()).unwrap().as_deref(), Some("v1"));
        assert!(entry_in(OLD_KEYCHAIN_SERVICES[0], &key).unwrap().get_password().is_err());
        secret_delete(key).unwrap();
    }
}
