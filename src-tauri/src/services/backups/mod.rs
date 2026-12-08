mod archive;

use std::{
    fs, io,
    path::{Path, PathBuf},
};

use chrono::{DateTime, Duration, Utc};
use rusqlite::{
    Connection, OptionalExtension,
    backup::{Backup, StepResult},
};
use serde::Serialize;
use uuid::Uuid;

use crate::infrastructure::{covers, database};

pub(crate) use archive::summary as read_summary;
pub use archive::{Kind, Prepared, Summary, create, prepare};
pub type Result<T> = std::result::Result<T, BackupError>;

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum BackupError {
    Io,
    InvalidArchive,
    Incompatible,
    UnsafePath,
    ArchiveLimit,
    InvalidDatabase,
    MissingImage,
    NoPreview,
    InvalidDestination,
    RestoreFailed,
}

impl From<io::Error> for BackupError {
    fn from(_: io::Error) -> Self {
        Self::Io
    }
}

impl From<zip::result::ZipError> for BackupError {
    fn from(_: zip::result::ZipError) -> Self {
        Self::InvalidArchive
    }
}

impl From<rusqlite::Error> for BackupError {
    fn from(_: rusqlite::Error) -> Self {
        Self::InvalidDatabase
    }
}

impl From<database::DatabaseError> for BackupError {
    fn from(_: database::DatabaseError) -> Self {
        Self::InvalidDatabase
    }
}

const AUTOMATIC_KEY: &str = "backup.automatic.enabled";
const MANUAL_SUCCESS_KEY: &str = "backup.manual.last_success";
const RETENTION: usize = 5;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    automatic: bool,
    last_success: Option<DateTime<Utc>>,
}

pub fn folder(root: &Path, name: &str) -> Result<PathBuf> {
    let path = root.canonicalize()?.join("backups").join(name);
    fs::create_dir_all(&path)?;
    if path.canonicalize()? != path {
        return Err(BackupError::UnsafePath);
    }
    Ok(path)
}

fn filename(prefix: &str, at: DateTime<Utc>) -> String {
    format!(
        "{prefix}-{}-{}.zip",
        at.format("%Y%m%dT%H%M%SZ"),
        Uuid::new_v4()
    )
}

pub(crate) fn generated_backup_name(name: &str, prefix: &str) -> bool {
    name.strip_prefix(prefix)
        .and_then(|name| name.strip_prefix('-'))
        .and_then(|name| name.strip_suffix(".zip"))
        .and_then(|name| name.split_once('-'))
        .is_some_and(|(date, id)| date.len() == 16 && covers::valid_key(id))
}

pub(crate) fn record_manual_success(root: &Path, date: DateTime<Utc>) -> Result<()> {
    database::open(root)?.execute(
        "INSERT INTO settings(key,value) VALUES (?1, json_quote(?2))
         ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        rusqlite::params![MANUAL_SUCCESS_KEY, date.to_rfc3339()],
    )?;
    Ok(())
}

pub(crate) fn manual_success(connection: &Connection) -> rusqlite::Result<Option<DateTime<Utc>>> {
    connection
        .query_row(
            "SELECT json_extract(value, '$') FROM settings WHERE key=?1",
            [MANUAL_SUCCESS_KEY],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map(|date| date.and_then(|date| date.parse().ok()))
}

fn automatic_files(root: &Path) -> Result<Vec<(DateTime<Utc>, PathBuf)>> {
    let mut files = Vec::new();
    for entry in fs::read_dir(folder(root, "automatic")?)? {
        let entry = entry?;
        let Some(name) = entry.file_name().into_string().ok() else {
            continue;
        };
        if generated_backup_name(&name, "automatic") && entry.file_type()?.is_file() {
            let path = entry.path();
            if let Ok(summary) = archive::summary(&path)
                && summary.kind == Kind::Automatic
            {
                files.push((summary.created_at, path));
            }
        }
    }
    files.sort_unstable_by(|a, b| b.cmp(a));
    Ok(files)
}

pub fn status(root: &Path, enabled: Option<bool>) -> Result<Status> {
    let connection = database::open(root)?;
    if let Some(enabled) = enabled {
        connection.execute(
            "INSERT INTO settings(key,value) VALUES (?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            rusqlite::params![AUTOMATIC_KEY, enabled.to_string()],
        )?;
    }
    let disabled = connection
        .query_row(
            "SELECT value = 'false' FROM settings WHERE key=?1",
            [AUTOMATIC_KEY],
            |row| row.get::<_, bool>(0),
        )
        .optional()?
        .unwrap_or(false);
    let last_success = automatic_files(root)?.first().map(|(at, _)| *at);
    Ok(Status {
        automatic: !disabled,
        last_success,
    })
}

pub fn automatic(root: &Path, now: DateTime<Utc>) -> Result<Status> {
    let current = status(root, None)?;
    if !current.automatic
        || current
            .last_success
            .is_some_and(|previous| now - previous < Duration::days(1))
    {
        return Ok(current);
    }
    let destination = folder(root, "automatic")?.join(filename("automatic", now));
    create(root, &destination, Kind::Automatic, now)?;
    for (_, path) in automatic_files(root)?.into_iter().skip(RETENTION) {
        let _ = fs::remove_file(path);
    }
    Ok(Status {
        last_success: Some(now),
        ..current
    })
}

pub fn verify_destination(path: &Path, extension: &str) -> Result<()> {
    if path
        .extension()
        .and_then(|part| part.to_str())
        .is_some_and(|part| part.eq_ignore_ascii_case(extension))
        && path.is_absolute()
    {
        Ok(())
    } else {
        Err(BackupError::InvalidDestination)
    }
}

fn replace_database(source: &Connection, destination: &mut Connection) -> Result<()> {
    let operation = Backup::new(source, destination)?;
    if operation.step(-1)? == StepResult::Done {
        Ok(())
    } else {
        Err(BackupError::RestoreFailed)
    }
}

pub fn restore(root: &Path, prepared: Prepared) -> Result<()> {
    restore_with(root, prepared, replace_database)
}

fn restore_with(
    root: &Path,
    prepared: Prepared,
    apply: impl FnOnce(&Connection, &mut Connection) -> Result<()>,
) -> Result<()> {
    let now = Utc::now();
    let preventive = folder(root, "preventive")?.join(filename("preventive", now));
    create(root, &preventive, Kind::Preventive, now)?;

    let mut current = database::open(root)?;
    let previous_assets = archive::assets(&current)?;
    let source = database::open(prepared.directory.path())?;
    let restored_assets = archive::assets(&source)?;
    let mut installed = Vec::new();
    let result = (|| -> Result<()> {
        super::preferences::normalize_restored_theme(&source)?;
        fs::create_dir_all(root.join("covers"))?;
        let destination = covers::managed_root(root).ok_or(BackupError::UnsafePath)?;
        for (key, files) in restored_assets {
            let fresh = Uuid::new_v4().to_string();
            let staged = prepared.directory.path().join("covers").join(&key);
            for name in files {
                fs::OpenOptions::new()
                    .write(true)
                    .open(staged.join(name))?
                    .sync_all()?;
            }
            fs::rename(staged, destination.join(&fresh))?;
            installed.push(fresh.clone());
            for sql in [
                "UPDATE series SET cover_key=?1 WHERE cover_key=?2",
                "UPDATE series SET panorama_key=?1 WHERE panorama_key=?2",
                "UPDATE series SET banner_key=?1 WHERE banner_key=?2",
                "UPDATE contents SET cover_key=?1 WHERE cover_key=?2",
            ] {
                source.execute(sql, [&fresh, &key])?;
            }
        }
        apply(&source, &mut current)
    })();
    if result.is_ok() {
        for key in previous_assets.into_keys() {
            covers::remove(root, &key);
        }
    } else {
        for key in installed {
            covers::remove(root, &key);
        }
    }
    result.map_err(|_| BackupError::RestoreFailed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{Engine, engine::general_purpose::STANDARD};
    use image::{DynamicImage, ImageFormat};
    use std::io::{Cursor, Write};
    use tempfile::tempdir;
    use zip::{ZipArchive, ZipWriter, write::SimpleFileOptions};

    fn asset(root: &Path) -> String {
        let mut bytes = Cursor::new(Vec::new());
        DynamicImage::new_rgb8(16, 9)
            .write_to(&mut bytes, ImageFormat::Png)
            .unwrap();
        let replacement = covers::CoverChange::Replace {
            data: STANDARD.encode(bytes.into_inner()),
        };
        let prepared = replacement.prepare().unwrap();
        prepared
            .persist::<_, covers::CoverError>(root, None, |key| Ok(key.unwrap().to_owned()))
            .unwrap()
    }

    fn banner_asset(root: &Path) -> String {
        let mut bytes = Cursor::new(Vec::new());
        DynamicImage::new_rgb8(48, 20)
            .write_to(&mut bytes, ImageFormat::Png)
            .unwrap();
        covers::CoverChange::Replace {
            data: STANDARD.encode(bytes.into_inner()),
        }
        .prepare_banner()
        .unwrap()
        .persist::<_, covers::CoverError>(root, None, |key| Ok(key.unwrap().to_owned()))
        .unwrap()
    }

    #[test]
    fn restores_wal_snapshot_images_relationships_and_settings_with_a_preventive_copy() {
        let temporary = tempdir().unwrap();
        let source = temporary.path().join("source");
        let destination = temporary.path().join("destination");
        let live = database::open(&source).unwrap();
        live.pragma_update(None, "journal_mode", "WAL").unwrap();
        live.pragma_update(None, "wal_autocheckpoint", 0).unwrap();
        let [poster, backdrop, entry] = [asset(&source), asset(&source), asset(&source)];
        let banner = banner_asset(&source);
        fs::write(
            source
                .join("covers")
                .join(&poster)
                .join("thumbnail-v1.cache"),
            b"derived",
        )
        .unwrap();
        live.execute(
            "INSERT INTO series(title,normalized_title,cover_key,panorama_key,favorite,description,
             banner_key,banner_x,banner_y,banner_width,banner_height)
             VALUES ('Órbita','orbita',?1,?2,1,'Descripción',?3,28,80,48,20)",
            [&poster, &backdrop, &banner],
        )
        .unwrap();
        live.execute_batch(
            "INSERT INTO genres(name,normalized_name) VALUES ('Drama','drama');
             INSERT INTO series_genres VALUES (1,1);
             INSERT INTO categories(name,normalized_name) VALUES ('Corto','corto');",
        )
        .unwrap();
        live.execute(
            "INSERT INTO contents(series_id,category_id,title,sort_order,cover_key,rating_tenths,total_episodes)
             VALUES (1,1,'Piloto',0,?1,95,3)", [&entry],
        ).unwrap();
        live.execute_batch(
            r#"UPDATE watch_sessions SET status='watching',watched_episodes=1,started_on='2025-05-01';
             INSERT INTO settings VALUES ('catalog.preferences.v1','{"language":"en","theme":"light","links":{"favoriteOnly":true},"linkViews":{"favorites":{"categoryIds":[4],"sortBy":"updated","direction":"desc"},"recent":{"categoryIds":[4]},"series":{"sortBy":"count_desc"}}}');
             INSERT INTO settings VALUES ('backup.automatic.enabled','false');
             INSERT INTO media_link_categories VALUES (4,'OP','op'), (5,'Otros','otros');
             INSERT INTO media_links (id,content_id,category_id,name,url,sort_order,favorite,global_order)
             VALUES (14,1,4,'Apertura','https://example.com/op',1,1,0),
                    (15,1,4,'Alternativa','https://vimeo.com/123',0,0,1);
             INSERT INTO media_link_recency VALUES (14,1700010000001),(15,1700010000000);"#,
        ).unwrap();
        assert!(source.join("database.sqlite3-wal").exists());
        let path = temporary.path().join("manual.zip");
        let summary = create(&source, &path, Kind::Manual, Utc::now()).unwrap();
        assert_eq!(
            (
                summary.series_count,
                summary.content_count,
                summary.image_count
            ),
            (1, 1, 4)
        );
        let zip = ZipArchive::new(fs::File::open(&path).unwrap()).unwrap();
        assert_eq!(zip.len(), 6);
        assert!(
            !zip.file_names()
                .map(|name| name.unwrap())
                .any(|name| name.ends_with("-wal") || name.ends_with("-shm"))
        );
        database::open(&destination)
            .unwrap()
            .execute(
                "INSERT INTO series(title,normalized_title) VALUES ('Anterior','anterior')",
                [],
            )
            .unwrap();

        let preview = prepare(&destination, &path).unwrap();
        assert_eq!(preview.summary, summary);
        restore(&destination, preview).unwrap();
        let reopened = database::open(&destination).unwrap();
        assert_eq!(
            crate::repositories::media_links::recency(&reopened).unwrap(),
            crate::repositories::media_links::recency(&live).unwrap()
        );
        let catalog = crate::repositories::catalog(&reopened).unwrap();
        let series = &catalog.series[0];
        assert_eq!(series.title, "Órbita");
        assert_eq!(series.genre_ids, [1]);
        assert_eq!(series.rating_average, Some(9.5));
        assert!(series.favorite);
        let item = crate::repositories::content::list(&reopened, series.id)
            .unwrap()
            .items
            .remove(0);
        assert_eq!(item.category_id, 1);
        assert_eq!(item.watch.session.started_on.as_deref(), Some("2025-05-01"));
        assert!(item.media_links[1].favorite);
        assert_eq!(
            crate::repositories::media_links::global_order(&reopened).unwrap(),
            [14, 15]
        );
        assert_eq!(item.watch.session.watched_episodes, 1);
        assert_eq!(summary.schema_version, 10);
        let restored_banner = series.banner.as_ref().unwrap();
        assert_ne!(restored_banner.key, banner);
        assert_eq!(
            (
                restored_banner.frame.x,
                restored_banner.frame.y,
                restored_banner.frame.width,
                restored_banner.frame.height
            ),
            (28, 80, 48, 20)
        );
        assert_eq!(
            covers::banner(&destination, &restored_banner.key),
            covers::banner(&source, &banner)
        );
        assert!(covers::original(&destination, &restored_banner.key).is_none());
        assert_eq!(
            item.media_links
                .iter()
                .map(|link| link.id)
                .collect::<Vec<_>>(),
            [15, 14]
        );
        assert_eq!(item.media_links[0].url, "https://vimeo.com/123");
        let media_categories = crate::repositories::taxonomy::list(
            &reopened,
            crate::repositories::taxonomy::Group::MediaLinkCategory,
        )
        .unwrap();
        assert!(
            media_categories
                .iter()
                .any(|term| term.name == "OP" && term.usage == 2)
        );
        assert!(
            media_categories
                .iter()
                .any(|term| term.name == "Otros" && term.usage == 0)
        );
        for (original, restored) in [
            (&poster, series.cover_key.as_ref().unwrap()),
            (&backdrop, series.panorama_key.as_ref().unwrap()),
            (&entry, item.cover_key.as_ref().unwrap()),
        ] {
            assert_ne!(original, restored);
            assert_eq!(
                covers::original(&source, original),
                covers::original(&destination, restored)
            );
        }
        assert!(!status(&destination, None).unwrap().automatic);
        let value = super::super::preferences::access(&destination, None).unwrap();
        assert_eq!(value.language, super::super::preferences::Language::En);
        let theme: String = database::open(&destination)
            .unwrap()
            .query_row(
                "SELECT json_extract(value, '$.theme') FROM settings WHERE key='catalog.preferences.v1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(theme, "dark");
        assert_eq!(
            value,
            super::super::preferences::access(&source, None).unwrap()
        );
        let serialized = serde_json::to_value(value).unwrap();
        assert_eq!(
            serialized["linkViews"]["favorites"]["categoryIds"],
            serde_json::json!([4])
        );
        assert_eq!(serialized["linkViews"]["series"]["sortBy"], "count_desc");
        let preventive = fs::read_dir(folder(&destination, "preventive").unwrap())
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        assert_eq!(
            prepare(&destination, &preventive).unwrap().summary.kind,
            Kind::Preventive
        );
    }

    #[test]
    fn rejects_a_banner_whose_dimensions_disagree_with_the_database() {
        let temp = tempdir().unwrap();
        let root = temp.path();
        let connection = database::open(root).unwrap();
        let key = banner_asset(root);
        connection.execute(
            "INSERT INTO series (title, normalized_title, banner_key, banner_width, banner_height)
             VALUES ('Serie', 'serie', ?1, 100, 20)", [&key],
        ).unwrap();
        let path = root.join("banner.zip");
        create(root, &path, Kind::Manual, Utc::now()).unwrap();
        assert!(matches!(
            prepare(root, &path),
            Err(BackupError::InvalidDatabase)
        ));
    }

    #[test]
    fn interrupted_sqlite_restore_leaves_previous_rows_and_images_available() {
        let temporary = tempdir().unwrap();
        let source = temporary.path().join("replacement");
        let destination = temporary.path().join("current");
        for (root, title) in [(&source, "Nueva"), (&destination, "Anterior")] {
            let storage = database::open(root).unwrap();
            let key = asset(root);
            storage
                .execute(
                    "INSERT INTO series(title,normalized_title,cover_key) VALUES (?1,?1,?2)",
                    [title, &key],
                )
                .unwrap();
        }
        let active = database::open(&destination).unwrap();
        active
            .execute_batch(
                "INSERT INTO categories VALUES (1,'Película','pelicula');
             INSERT INTO contents(series_id,category_id,title,sort_order) VALUES (1,1,'Parte',0);
             INSERT INTO media_link_categories VALUES (1,'OP','op');
             INSERT INTO media_links (content_id,category_id,name,url,sort_order)
                VALUES (1,1,'Tema','https://example.com/',0);
             INSERT INTO media_link_recency VALUES (1,1700000000000);",
            )
            .unwrap();
        let previous_history = crate::repositories::media_links::recency(&active).unwrap();
        let before = archive::assets(&database::open(&destination).unwrap()).unwrap();
        let zip = temporary.path().join("source.zip");
        create(&source, &zip, Kind::Manual, Utc::now()).unwrap();
        let staged = prepare(&destination, &zip).unwrap();
        assert_eq!(
            restore_with(&destination, staged, |from, to| {
                let op = Backup::new(from, to).unwrap();
                assert_eq!(op.step(1).unwrap(), StepResult::More);
                Err(BackupError::Io)
            }),
            Err(BackupError::RestoreFailed)
        );
        let current = database::open(&destination).unwrap();
        assert_eq!(
            crate::repositories::media_links::recency(&current).unwrap(),
            previous_history
        );
        assert_eq!(
            crate::repositories::catalog(&current).unwrap().series[0].title,
            "Anterior"
        );
        assert_eq!(archive::assets(&current).unwrap(), before);
        assert_eq!(fs::read_dir(destination.join("covers")).unwrap().count(), 1);
        assert!(covers::original(&destination, before.first_key_value().unwrap().0).is_some());
        assert_eq!(
            fs::read_dir(folder(&destination, "preventive").unwrap())
                .unwrap()
                .count(),
            1
        );
    }

    #[test]
    fn rejects_corrupt_digests_traversal_and_future_versions() {
        let temporary = tempdir().unwrap();
        let root = temporary.path();
        let source = root.join("original.zip");
        create(root, &source, Kind::Manual, Utc::now()).unwrap();
        let mut valid = ZipArchive::new(fs::File::open(&source).unwrap()).unwrap();
        let manifest: serde_json::Value =
            serde_json::from_reader(valid.by_name("manifest.json").unwrap()).unwrap();
        for (index, name, schema, error) in [
            (0, "database.sqlite3", 6, BackupError::InvalidArchive),
            (1, "../database.sqlite3", 6, BackupError::UnsafePath),
            (2, "database.sqlite3", 999, BackupError::Incompatible),
        ] {
            let target = root.join(format!("bad-{index}.zip"));
            let mut writer = ZipWriter::new(fs::File::create(&target).unwrap());
            writer
                .start_file(name, SimpleFileOptions::default())
                .unwrap();
            let mut altered = manifest.clone();
            altered["schemaVersion"] = schema.into();
            let size = altered["files"]["database.sqlite3"]["size"]
                .as_u64()
                .unwrap() as usize;
            writer.write_all(&vec![0; size]).unwrap();
            writer
                .start_file("manifest.json", SimpleFileOptions::default())
                .unwrap();
            serde_json::to_writer(&mut writer, &altered).unwrap();
            writer.finish().unwrap();
            assert!(matches!(prepare(root, &target), Err(found) if found == error));
        }
        let corrupt = root.join("truncated.zip");
        fs::write(&corrupt, b"PK\x03\x04").unwrap();
        assert!(matches!(
            prepare(root, &corrupt),
            Err(BackupError::InvalidArchive)
        ));
    }

    #[test]
    fn preserves_five_automatic_copies_and_manual_files_until_a_verified_write() {
        let temporary = tempdir().unwrap();
        let root = temporary.path();
        let start = Utc::now();
        database::open(root).unwrap();
        let manual = folder(root, "automatic")
            .unwrap()
            .join(filename("automatic", start));
        create(root, &manual, Kind::Manual, start).unwrap();
        for day in 0..7 {
            automatic(root, start + Duration::days(day)).unwrap();
        }
        let previous = automatic_files(root).unwrap();
        assert_eq!(previous.len(), 5);
        assert!(manual.exists());
        assert_eq!(
            automatic(root, start + Duration::days(6))
                .unwrap()
                .last_success,
            Some(start + Duration::days(6))
        );
        let nonexistent = Uuid::new_v4().to_string();
        database::open(root)
            .unwrap()
            .execute(
                "INSERT INTO series(title,normalized_title,cover_key) VALUES ('Serie','serie',?1)",
                [&nonexistent],
            )
            .unwrap();
        assert!(matches!(
            automatic(root, start + Duration::days(7)),
            Err(BackupError::MissingImage)
        ));
        assert_eq!(automatic_files(root).unwrap(), previous);
        status(root, Some(false)).unwrap();
        assert!(
            !automatic(root, start + Duration::days(7))
                .unwrap()
                .automatic
        );
    }
}
