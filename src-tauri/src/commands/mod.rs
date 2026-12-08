pub mod backups;
pub mod maintenance;
pub use backups::RestorePreview;

use std::{
    fs::{File, OpenOptions},
    path::PathBuf,
    sync::{Arc, RwLock},
};

use serde::Serialize;
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

use crate::{infrastructure::database::DatabaseError, services::health};
use crate::{
    repositories::{Catalog, content::SeriesContents},
    services::{
        catalog::{self, CatalogError, SaveSeries},
        content::{self, Placement, SaveContent},
        insights::{self, ContinueItem, Statistics},
        media_links,
        preferences::{self, Preferences},
        taxonomy::{self, Change, Taxonomy},
        watch::{self, WatchUpdate},
    },
};

pub struct StorageLocation {
    pub root: Option<PathBuf>,
    pub gate: Arc<RwLock<()>>,
    _lease: Option<File>,
}

impl StorageLocation {
    pub fn new(mut root: Option<PathBuf>) -> Self {
        let lease = root.as_deref().and_then(|root| {
            std::fs::create_dir_all(root).ok()?;
            let lock = OpenOptions::new()
                .read(true)
                .write(true)
                .create(true)
                .truncate(false)
                .open(root.join("library.lock"))
                .ok()?;
            lock.try_lock().ok()?;
            Some(lock)
        });
        if lease.is_none() {
            root = None;
        }
        Self {
            root,
            gate: Arc::new(RwLock::new(())),
            _lease: lease,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageHealth {
    schema_version: i32,
}

#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
pub enum HealthError {
    DataDirectoryUnavailable,
    DatabaseUnavailable,
    SchemaUnreadable,
    SchemaUnsupported,
    UpgradeBackupFailed,
    MigrationFailed,
    DiagnosticFailed,
}

impl From<DatabaseError> for HealthError {
    fn from(error: DatabaseError) -> Self {
        match error {
            DatabaseError::CreateDirectory => Self::DataDirectoryUnavailable,
            DatabaseError::Open | DatabaseError::Configure => Self::DatabaseUnavailable,
            DatabaseError::ReadSchema => Self::SchemaUnreadable,
            DatabaseError::UnsupportedSchema => Self::SchemaUnsupported,
            DatabaseError::Migrate => Self::MigrationFailed,
            DatabaseError::UpgradeBackup => Self::UpgradeBackupFailed,
        }
    }
}

#[derive(Serialize)]
pub struct IpcError {
    code: HealthError,
}

#[tauri::command]
pub async fn storage_health(
    location: State<'_, StorageLocation>,
) -> Result<StorageHealth, IpcError> {
    let check = async {
        let data_dir = location
            .root
            .clone()
            .ok_or(HealthError::DataDirectoryUnavailable)?;
        let gate = location.gate.clone();
        let schema_version = tauri::async_runtime::spawn_blocking(move || {
            let _operation = gate.read().map_err(|_| HealthError::DiagnosticFailed)?;
            health::check_storage(&data_dir).map_err(HealthError::from)
        })
        .await
        .map_err(|_| HealthError::DiagnosticFailed)??;
        Ok(StorageHealth { schema_version })
    };
    check.await.map_err(|code| IpcError { code })
}

#[derive(Serialize)]
pub struct CatalogIpcError {
    code: CatalogError,
}

fn with_catalog_gate<T>(
    gate: &RwLock<()>,
    task: impl FnOnce() -> Result<T, CatalogError>,
) -> Result<T, CatalogError> {
    let _operation = gate.read().map_err(|_| CatalogError::CatalogUnavailable)?;
    task()
}

async fn catalog_task<T: Send + 'static>(
    location: &StorageLocation,
    task: impl FnOnce(&std::path::Path) -> Result<T, CatalogError> + Send + 'static,
) -> Result<T, CatalogIpcError> {
    let unavailable = || CatalogIpcError {
        code: CatalogError::CatalogUnavailable,
    };
    let root = location.root.clone().ok_or_else(unavailable)?;
    let gate = location.gate.clone();
    tauri::async_runtime::spawn_blocking(move || with_catalog_gate(&gate, || task(&root)))
        .await
        .map_err(|_| unavailable())?
        .map_err(|code| CatalogIpcError { code })
}

#[cfg(test)]
mod recency_tests {
    use super::*;
    use crate::{infrastructure::database, repositories::media_links as repo, services::backups};

    #[test]
    fn a_concurrent_restore_replaces_history_after_the_external_handoff() {
        let temp = tempfile::tempdir().unwrap();
        let current = temp.path().join("current");
        let source = temp.path().join("replacement");
        for (root, slug) in [(&current, "current"), (&source, "new")] {
            let db = database::open(root).unwrap();
            db.execute_batch(
                "INSERT INTO series(title,normalized_title) VALUES ('Serie','serie');
                 INSERT INTO categories VALUES (1,'Temporada','temporada');
                 INSERT INTO contents(series_id,category_id,title,sort_order) VALUES (1,1,'Parte',0);
                 INSERT INTO media_link_categories VALUES (1,'OP','op');",
            ).unwrap();
            db.execute(
                "INSERT INTO media_links(id,content_id,category_id,name,url,sort_order) VALUES (10,1,1,'Tema',?1,0)",
                [format!("https://example.com/{slug}")],
            ).unwrap();
        }
        let zip = temp.path().join("new.zip");
        backups::create(&source, &zip, backups::Kind::Manual, chrono::Utc::now()).unwrap();
        let prepared = backups::prepare(&current, &zip).unwrap();
        let gate = RwLock::new(());
        let (enter, inside) = std::sync::mpsc::channel();
        let (release, released) = std::sync::mpsc::channel();
        std::thread::scope(|scope| {
            let current = &current;
            let gate = &gate;
            let opener = scope.spawn(move || {
                with_catalog_gate(gate, || {
                    media_links::open_external(current, 10, |url| {
                        assert_eq!(url.as_str(), "https://example.com/current");
                        enter.send(()).unwrap();
                        released.recv().unwrap();
                        Ok(())
                    })
                })
            });
            inside
                .recv_timeout(std::time::Duration::from_secs(3))
                .unwrap();
            let blocked = matches!(gate.try_write(), Err(std::sync::TryLockError::WouldBlock));
            let restore = scope.spawn(move || {
                let _guard = gate.write().unwrap();
                assert_eq!(
                    repo::recency(&database::open(current).unwrap()).unwrap()[0].id,
                    10
                );
                backups::restore(current, prepared).unwrap();
            });
            release.send(()).unwrap();
            assert!(blocked);
            assert_eq!(
                opener.join().unwrap(),
                Ok(media_links::OpenOutcome::Recorded)
            );
            restore.join().unwrap();
        });
        let db = database::open(&current).unwrap();
        assert_eq!(repo::url(&db, 10).unwrap(), "https://example.com/new");
        assert!(repo::recency(&db).unwrap().is_empty());
    }
}

#[tauri::command]
pub async fn media_link_change(
    location: State<'_, StorageLocation>,
    series_id: i64,
    content_id: i64,
    change: media_links::Change,
) -> Result<SeriesContents, CatalogIpcError> {
    catalog_task(&location, move |root| {
        media_links::change(root, series_id, content_id, change)
    })
    .await
}

#[tauri::command]
pub async fn media_link_library(
    location: State<'_, StorageLocation>,
) -> Result<media_links::LinkLibrary, CatalogIpcError> {
    catalog_task(&location, media_links::library).await
}

#[tauri::command]
pub async fn media_link_reorder(
    location: State<'_, StorageLocation>,
    id: i64,
    target_id: i64,
    placement: Placement,
) -> Result<(), CatalogIpcError> {
    catalog_task(&location, move |root| {
        media_links::reorder(root, id, target_id, placement)
    })
    .await
}

#[tauri::command]
pub async fn media_link_open(
    app: AppHandle,
    location: State<'_, StorageLocation>,
    id: i64,
) -> Result<media_links::OpenOutcome, CatalogIpcError> {
    catalog_task(&location, move |root| {
        media_links::open_external(root, id, |url| {
            app.opener()
                .open_url(url.as_str(), None::<&str>)
                .map_err(|_| CatalogError::MediaLinkOpenFailed)
        })
    })
    .await
}

#[tauri::command]
pub async fn media_link_recency(
    location: State<'_, StorageLocation>,
    change: Option<media_links::RecencyChange>,
) -> Result<Option<Vec<crate::repositories::media_links::Recency>>, CatalogIpcError> {
    catalog_task(&location, move |root| media_links::recency(root, change)).await
}

#[tauri::command]
pub async fn library_statistics(
    location: State<'_, StorageLocation>,
) -> Result<Statistics, CatalogIpcError> {
    catalog_task(&location, insights::statistics).await
}

#[tauri::command]
pub async fn continue_watching(
    location: State<'_, StorageLocation>,
) -> Result<Vec<ContinueItem>, CatalogIpcError> {
    catalog_task(&location, insights::continue_watching).await
}

#[tauri::command]
pub async fn catalog_list(
    location: State<'_, StorageLocation>,
) -> Result<Catalog, CatalogIpcError> {
    catalog_task(&location, catalog::list).await
}

#[tauri::command]
pub async fn catalog_preferences(
    location: State<'_, StorageLocation>,
    value: Option<Preferences>,
) -> Result<Preferences, CatalogIpcError> {
    catalog_task(&location, move |root| preferences::access(root, value)).await
}

#[tauri::command]
pub async fn catalog_taxonomy(
    location: State<'_, StorageLocation>,
    change: Option<Change>,
) -> Result<Taxonomy, CatalogIpcError> {
    catalog_task(&location, move |root| taxonomy::access(root, change)).await
}

#[tauri::command]
pub async fn series_save(
    location: State<'_, StorageLocation>,
    input: SaveSeries,
) -> Result<Catalog, CatalogIpcError> {
    catalog_task(&location, move |root| catalog::save(root, input)).await
}

#[tauri::command]
pub async fn series_favorite(
    location: State<'_, StorageLocation>,
    id: i64,
    favorite: bool,
) -> Result<Catalog, CatalogIpcError> {
    catalog_task(&location, move |root| catalog::favorite(root, id, favorite)).await
}

#[tauri::command]
pub async fn series_delete(
    location: State<'_, StorageLocation>,
    id: i64,
) -> Result<Catalog, CatalogIpcError> {
    catalog_task(&location, move |root| catalog::delete(root, id)).await
}

#[tauri::command]
pub async fn content_list(
    location: State<'_, StorageLocation>,
    series_id: i64,
) -> Result<SeriesContents, CatalogIpcError> {
    catalog_task(&location, move |root| content::list(root, series_id)).await
}

#[tauri::command]
pub async fn content_save(
    location: State<'_, StorageLocation>,
    input: SaveContent,
) -> Result<SeriesContents, CatalogIpcError> {
    catalog_task(&location, move |root| content::save(root, input)).await
}

#[tauri::command]
pub async fn content_delete(
    location: State<'_, StorageLocation>,
    series_id: i64,
    id: i64,
) -> Result<SeriesContents, CatalogIpcError> {
    catalog_task(&location, move |root| content::delete(root, series_id, id)).await
}

#[tauri::command]
pub async fn content_reorder(
    location: State<'_, StorageLocation>,
    series_id: i64,
    id: i64,
    target_id: i64,
    placement: Placement,
) -> Result<SeriesContents, CatalogIpcError> {
    catalog_task(&location, move |root| {
        content::reorder(root, series_id, id, target_id, placement)
    })
    .await
}

#[tauri::command]
pub async fn watch_update(
    location: State<'_, StorageLocation>,
    input: WatchUpdate,
) -> Result<SeriesContents, CatalogIpcError> {
    catalog_task(&location, move |root| watch::update(root, input)).await
}
