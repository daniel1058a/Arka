mod commands;
mod domain;
mod infrastructure;
mod repositories;
mod services;

use services::images::{self, ImageQueue, Variant};
use tauri::{Emitter, Manager};

pub fn run() {
    tauri::Builder::default()
        .plugin(
            tauri_plugin_opener::Builder::new()
                .open_js_links_on_click(false)
                .build(),
        )
        .register_asynchronous_uri_scheme_protocol("mylist-cover", |context, request, responder| {
            let handle = context.app_handle().clone();
            let location = handle.state::<commands::StorageLocation>();
            let root = location.root.clone();
            let gate = location.gate.clone();
            tauri::async_runtime::spawn_blocking(move || {
                let image = if request.method() == tauri::http::Method::GET {
                    root.as_deref().and_then(|root| {
                        let _operation = gate.read().ok()?;
                        let key = request.uri().path().strip_prefix('/')?;
                        let query = request.uri().query();
                        if query == Some("variant=banner") {
                            infrastructure::covers::banner(root, key)
                        } else {
                            let queue = handle.try_state::<ImageQueue>();
                            images::load(root, key, Variant::from_query(query)?, queue.as_deref())
                        }
                    })
                } else {
                    None
                };
                let response = tauri::http::Response::builder()
                    .header("X-Content-Type-Options", "nosniff")
                    .header("Cache-Control", "no-store");
                let response = match image {
                    Some((mime, bytes)) => response.header("Content-Type", mime).body(bytes),
                    None => response.status(404).body(Vec::new()),
                }
                .expect("Respuesta de portada válida");
                responder.respond(response);
            });
        })
        .setup(|app| {
            let location = commands::StorageLocation::new(app.path().app_data_dir().ok());
            if let Some(root) = location.root.clone() {
                let handle = app.handle().clone();
                if let Ok(queue) = ImageQueue::new(root, location.gate.clone(), move |job| {
                    let _ = handle.emit_to("main", "image-variant-ready", job);
                }) {
                    app.manage(queue);
                }
            }
            app.manage(location);
            app.manage(commands::RestorePreview::default());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::storage_health,
            commands::catalog_list,
            commands::catalog_preferences,
            commands::catalog_taxonomy,
            commands::series_save,
            commands::series_favorite,
            commands::series_delete,
            commands::content_list,
            commands::content_save,
            commands::content_delete,
            commands::content_reorder,
            commands::media_link_change,
            commands::media_link_open,
            commands::media_link_library,
            commands::media_link_recency,
            commands::media_link_reorder,
            commands::watch_update,
            commands::library_statistics,
            commands::continue_watching,
            commands::backups::backup_access,
            commands::maintenance::library_maintenance,
        ])
        .run(tauri::generate_context!())
        .expect("No se pudo iniciar Arka");
}
