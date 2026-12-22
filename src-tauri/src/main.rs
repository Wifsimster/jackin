// Pas de console Windows derrière l'application installée.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod diagnostics;
mod sessions;
mod system;
mod updates;

fn main() {
    let started = diagnostics::Started::now();
    tauri::Builder::default()
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_window_state::Builder::new().build())
        .manage(started)
        .manage(sessions::Sessions::default())
        .manage(updates::Updates::default())
        .setup(|app| {
            updates::watch(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            diagnostics::interface_ready,
            diagnostics::measure,
            sessions::start_session,
            sessions::answer_prompt,
            sessions::send_input,
            sessions::resize,
            sessions::acknowledge,
            sessions::end_session,
            sessions::open_link,
            system::read_clipboard,
            system::write_clipboard,
            system::default_key,
            system::pick_key,
            updates::check_update,
            updates::install_update,
        ])
        .run(tauri::generate_context!())
        .expect("démarrage de JackIn");
}
