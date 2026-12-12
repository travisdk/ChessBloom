mod backup;
mod migrate;
mod oauth;
mod secrets;
mod selftest;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // first of all: brings the data over from before the rename, ahead of everything that opens a folder
        .plugin(migrate::init())
        .manage(oauth::OAuthState::default())
        .plugin(tauri_plugin_sql::Builder::default().build())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_http::init())
        .setup(|app| {
            // a restore chosen in the last run is put in place before the page opens the data
            backup::apply_pending_restore(app);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            backup::list_backups,
            backup::stage_restore,
            backup::restart_app,
            secrets::secret_get,
            secrets::secret_set,
            secrets::secret_delete,
            oauth::oauth_prepare,
            oauth::oauth_wait,
            oauth::oauth_cancel,
            selftest::selftest_requested,
            selftest::selftest_done
        ])
        .run(tauri::generate_context!())
        .expect("error while running ChessBloom");
}
