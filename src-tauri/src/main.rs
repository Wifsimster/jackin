// Pas de console Windows derrière l'application installée.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod agents;
mod diagnostics;
mod journal;
mod keys;
mod library;
mod rdp;
mod sessions;
#[cfg(windows)]
mod shared;
mod system;
mod updates;
mod vault;
mod window_buttons;

use tauri::Manager;
use tauri_plugin_window_state::StateFlags;

fn main() {
    let started = diagnostics::Started::now();
    tauri::Builder::default()
        // Chaque JackIn réécrit tout le fichier des sessions : un second effacerait ce que le premier
        // vient d'enregistrer. En premier, pour s'arrêter avant d'avoir rien ouvert.
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(
            // Jusqu'à la 0.5.1, l'état retenu dit de remettre la barre de titre de Windows.
            tauri_plugin_window_state::Builder::new()
                .with_state_flags(StateFlags::all() - StateFlags::DECORATIONS)
                .build(),
        )
        .manage(started)
        .manage(sessions::Sessions::default())
        .manage(updates::Updates::default())
        .manage(rdp::Screens::default())
        .manage(agents::Agents::default())
        .setup(|app| {
            journal::start(app.handle());
            vault::init();
            app.manage(library::Library::open(app.handle()));
            app.manage(agents::history(app.handle())?);
            updates::watch(app.handle().clone());
            // Réduit à 16 pixels, le logo complet devient illisible : Alt+Tab et l'aperçu de la barre
            // des tâches ont le leur.
            if let Some(window) = app.get_webview_window("main") {
                window.set_icon(tauri::include_image!("icons/title-bar.png"))?;
            }
            Ok(())
        })
        .register_uri_scheme_protocol("input", |context, request| {
            sessions::receive_input(context.app_handle(), request)
        })
        .invoke_handler(tauri::generate_handler![
            agents::list_agent_actions,
            agents::set_agents,
            agents::show_agent_history,
            diagnostics::interface_ready,
            diagnostics::measure,
            journal::show_journal,
            keys::list_keys,
            keys::describe_key,
            keys::generate_key,
            keys::import_key,
            keys::change_passphrase,
            keys::key_to_agent,
            keys::key_from_agent,
            keys::reveal_key,
            keys::install_key,
            library::read_library,
            library::save_session,
            library::delete_session,
            library::save_folder,
            library::move_item,
            library::delete_folder,
            library::list_backups,
            library::restore_backup,
            library::export_library,
            library::import_backup,
            library::pick_import,
            library::import_sessions,
            library::import_ssh_config,
            rdp::start_screen,
            rdp::end_screen,
            rdp::offer_clipboard,
            sessions::start_session,
            sessions::test_session,
            sessions::answer_prompt,
            sessions::resize,
            sessions::acknowledge,
            sessions::set_monitor,
            sessions::end_session,
            sessions::open_link,
            system::read_clipboard,
            system::write_clipboard,
            system::default_key,
            system::pick_key,
            system::save_text,
            updates::check_update,
            updates::install_update,
            updates::is_portable,
            window_buttons::press_window_button,
            window_buttons::place_window_buttons,
        ])
        .run(tauri::generate_context!())
        .expect("démarrage de JackIn");
}
