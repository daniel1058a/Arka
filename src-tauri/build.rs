fn main() {
    let manifest = tauri_build::AppManifest::new().commands(&[
        "storage_health",
        "catalog_list",
        "catalog_preferences",
        "catalog_taxonomy",
        "series_save",
        "series_favorite",
        "series_delete",
        "content_list",
        "content_save",
        "content_delete",
        "content_reorder",
        "media_link_change",
        "media_link_open",
        "media_link_library",
        "media_link_recency",
        "media_link_reorder",
        "watch_update",
        "library_statistics",
        "continue_watching",
        "backup_access",
        "library_maintenance",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("No se pudo preparar la aplicación Arka");
}
