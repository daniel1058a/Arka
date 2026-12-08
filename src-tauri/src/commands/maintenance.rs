use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

use super::StorageLocation;
use crate::services::maintenance::{self, Error, Report};

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Action {
    Inspect,
    Regenerate,
    OpenFolder,
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Outcome {
    Report { report: Box<Report> },
    Opened,
}

#[derive(Serialize)]
pub struct IpcError {
    code: Error,
}

#[tauri::command]
pub async fn library_maintenance(
    app: AppHandle,
    location: State<'_, StorageLocation>,
    action: Action,
) -> Result<Outcome, IpcError> {
    let root = location.root.clone().ok_or(IpcError {
        code: Error::Unavailable,
    })?;
    let gate = location.gate.clone();
    tauri::async_runtime::spawn_blocking(move || match action {
        Action::OpenFolder => {
            if !root.is_dir() {
                return Err(Error::OpenFolder);
            }
            app.opener()
                .open_path(root.to_string_lossy().into_owned(), None::<&str>)
                .map_err(|_| Error::OpenFolder)?;
            Ok(Outcome::Opened)
        }
        Action::Inspect | Action::Regenerate => {
            // The image worker and the catalog share this gate. Inspect a stable set of files.
            let _operation = gate.write().map_err(|_| Error::Unavailable)?;
            maintenance::inspect(&root, matches!(action, Action::Regenerate)).map(|report| {
                Outcome::Report {
                    report: Box::new(report),
                }
            })
        }
    })
    .await
    .map_err(|_| IpcError {
        code: Error::Unavailable,
    })?
    .map_err(|code| IpcError { code })
}
