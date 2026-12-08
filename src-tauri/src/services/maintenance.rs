use std::{
    collections::BTreeMap,
    fs::{self, File, Metadata},
    io::{self, Read},
    path::Path,
    time::Duration,
};

use chrono::{DateTime, Utc};
use rusqlite::{Connection, OpenFlags};
use serde::Serialize;

use super::{
    backups,
    images::{self, Variant},
};
use crate::infrastructure::{
    covers::{self, BANNER_FILE, LEGACY_THUMBNAIL, MAX_BYTES, ORIGINAL_FILE, valid_key},
    database::DATABASE_NAME,
};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum Check {
    Ok,
    Issues,
    #[default]
    Unavailable,
}

impl Check {
    fn from_result<T>(result: rusqlite::Result<T>, passed: impl FnOnce(T) -> bool) -> Self {
        match result {
            Ok(value) => {
                if passed(value) {
                    Self::Ok
                } else {
                    Self::Issues
                }
            }
            Err(_) => Self::Unavailable,
        }
    }
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Originals {
    valid: usize,
    missing: usize,
    corrupt: usize,
    inconsistent: usize,
    unavailable: usize,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Cache {
    ready: usize,
    missing: usize,
    corrupt: usize,
    possibly_obsolete: usize,
    unavailable: usize,
    regenerated: usize,
    failed: usize,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Storage {
    database: u64,
    originals: u64,
    optimized: u64,
    automatic_backups: u64,
    other: u64,
    incomplete: bool,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    integrity: Check,
    relationships: Check,
    relationship_issues: Option<i64>,
    series_count: Option<i64>,
    content_count: Option<i64>,
    references_checked: bool,
    originals: Originals,
    cache: Cache,
    can_regenerate: bool,
    storage: Storage,
    last_backup: Option<DateTime<Utc>>,
    backups_checked: bool,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Error {
    Unavailable,
    DatabaseCheck,
    OpenFolder,
}

#[derive(Default)]
struct References {
    cover: bool,
    panorama: bool,
    banner: Option<(u32, u32)>,
    conflict: bool,
}

impl References {
    fn variants(&self) -> impl Iterator<Item = Variant> + '_ {
        Variant::ALL.into_iter().filter(|variant| match variant {
            Variant::Thumbnail | Variant::Detail => self.cover,
            Variant::Panorama => self.panorama,
            Variant::Home => self.banner.is_some(),
        })
    }
}

fn references(connection: &Connection) -> rusqlite::Result<BTreeMap<String, References>> {
    let mut query = connection.prepare(
        "SELECT cover_key, 0, NULL, NULL FROM series WHERE cover_key IS NOT NULL
         UNION SELECT cover_key, 0, NULL, NULL FROM contents WHERE cover_key IS NOT NULL
         UNION SELECT panorama_key, 1, NULL, NULL FROM series WHERE panorama_key IS NOT NULL
         UNION SELECT banner_key, 2, banner_width, banner_height FROM series WHERE banner_key IS NOT NULL",
    )?;
    let mut data = BTreeMap::<String, References>::new();
    let mut rows = query.query([])?;
    while let Some(row) = rows.next()? {
        let reference = data.entry(row.get(0)?).or_default();
        match row.get::<_, i64>(1)? {
            0 => reference.cover = true,
            1 => reference.panorama = true,
            _ => {
                let dimensions = (row.get(2)?, row.get(3)?);
                reference.conflict |= reference.banner.is_some_and(|known| known != dimensions);
                reference.banner = Some(dimensions);
            }
        }
    }
    Ok(data)
}

// All paths passed here descend from a canonical application directory.
fn metadata(path: &Path) -> io::Result<Option<Metadata>> {
    let info = match fs::symlink_metadata(path) {
        Ok(info) => info,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    if info.file_type().is_symlink() || path.canonicalize()? != path {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "unmanaged path"));
    }
    Ok(Some(info))
}

fn open_read_only(root: &Path) -> Option<Connection> {
    let database = root.join(DATABASE_NAME);
    if !metadata(&database).ok()??.is_file() {
        return None;
    }
    let connection = Connection::open_with_flags(
        database,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .ok()?;
    connection.busy_timeout(Duration::from_secs(5)).ok()?;
    Some(connection)
}

fn relationship_issues(connection: &Connection) -> rusqlite::Result<i64> {
    connection.query_row(
        "SELECT (SELECT COUNT(*) FROM pragma_foreign_key_check)
         + (SELECT COUNT(*) FROM contents c WHERE
             (SELECT COUNT(*) FROM watch_sessions w WHERE w.content_id = c.id) <> 1)",
        [],
        |row| row.get(0),
    )
}

enum FileContents {
    Valid(Vec<u8>),
    Missing,
    Corrupt,
    Unavailable,
}

fn read_file(path: &Path, limit: usize) -> FileContents {
    let info = match metadata(path) {
        Ok(Some(info)) if info.is_file() => info,
        Ok(None) => return FileContents::Missing,
        _ => return FileContents::Unavailable,
    };
    if info.len() > limit as u64 {
        return FileContents::Corrupt;
    }
    let mut bytes = Vec::new();
    match File::open(path).and_then(|file| file.take(limit as u64 + 1).read_to_end(&mut bytes)) {
        Ok(size) if size <= limit => FileContents::Valid(bytes),
        Ok(_) => FileContents::Corrupt,
        Err(_) => FileContents::Unavailable,
    }
}

fn inspect_images(
    root: &Path,
    assets: &BTreeMap<String, References>,
    report: &mut Report,
    repair: bool,
) {
    for (key, reference) in assets {
        if !valid_key(key)
            || reference.conflict
            || reference.banner.is_some() && (reference.cover || reference.panorama)
        {
            report.originals.inconsistent += 1;
            continue;
        }
        let folder = root.join("covers").join(key);
        let filename = if reference.banner.is_some() {
            BANNER_FILE
        } else {
            ORIGINAL_FILE
        };
        let original = match read_file(&folder.join(filename), MAX_BYTES) {
            FileContents::Valid(bytes) => bytes,
            FileContents::Missing => {
                report.originals.missing += 1;
                continue;
            }
            FileContents::Corrupt => {
                report.originals.corrupt += 1;
                continue;
            }
            FileContents::Unavailable => {
                report.originals.unavailable += 1;
                continue;
            }
        };
        let Ok((format, dimensions)) = covers::validate_original(&original) else {
            report.originals.corrupt += 1;
            continue;
        };
        if reference.banner.is_some_and(|stored| stored != dimensions) {
            report.originals.inconsistent += 1;
            continue;
        }
        report.originals.valid += 1;
        for variant in reference.variants() {
            let invalid = match read_file(&folder.join(variant.filename()), images::CACHE_LIMIT) {
                FileContents::Valid(bytes) => {
                    if images::valid_cache(bytes) {
                        report.cache.ready += 1;
                        continue;
                    }
                    &mut report.cache.corrupt
                }
                FileContents::Missing => &mut report.cache.missing,
                FileContents::Corrupt => &mut report.cache.corrupt,
                FileContents::Unavailable => {
                    report.cache.unavailable += 1;
                    continue;
                }
            };
            if repair {
                // Publish via the same atomic writer as the background image worker.
                if covers::asset_folder(root, key).as_ref() == Some(&folder)
                    && images::write_variant(&folder, variant, format, &original).is_ok()
                {
                    report.cache.regenerated += 1;
                    report.cache.ready += 1;
                    continue;
                }
                report.cache.failed += 1;
            }
            *invalid += 1;
        }
    }
}

fn scan_directory(path: &Path, mut visit: impl FnMut(&Path, &Metadata)) -> bool {
    match metadata(path) {
        Ok(None) => return true,
        Ok(Some(info)) if info.is_dir() => (),
        _ => return false,
    }
    let Ok(entries) = fs::read_dir(path) else {
        return false;
    };
    let mut complete = true;
    for entry in entries {
        let Ok(entry) = entry else {
            complete = false;
            continue;
        };
        let path = entry.path();
        match metadata(&path) {
            Ok(Some(info)) => visit(&path, &info),
            Ok(None) => (),
            Err(_) => complete = false,
        }
    }
    complete
}

fn optimized_name(name: &str) -> bool {
    name == LEGACY_THUMBNAIL
        || name
            .strip_suffix(".cache")
            .and_then(|name| name.rsplit_once("-v"))
            .is_some_and(|(base, version)| {
                ["thumbnail", "detail", "panorama", "home"].contains(&base)
                    && version.parse::<u32>().is_ok()
            })
}

fn image_storage(root: &Path, assets: Option<&BTreeMap<String, References>>, report: &mut Report) {
    let mut complete = true;
    let main_scan = scan_directory(&root.join("covers"), |folder, info| {
        let Some(key) = folder
            .file_name()
            .and_then(|name| name.to_str())
            .filter(|key| valid_key(key))
        else {
            return;
        };
        if !info.is_dir() {
            complete = false;
            return;
        }
        complete &= scan_directory(folder, |path, asset| {
            let Some(name) = path
                .file_name()
                .and_then(|name| name.to_str())
                .filter(|_| asset.is_file())
            else {
                return;
            };
            if [ORIGINAL_FILE, BANNER_FILE].contains(&name) {
                report.storage.originals += asset.len();
            } else if optimized_name(name) {
                report.storage.optimized += asset.len();
                if !Variant::ALL
                    .iter()
                    .any(|variant| variant.filename() == name)
                    || assets.is_some_and(|assets| {
                        !assets.get(key).is_some_and(|reference| {
                            reference
                                .variants()
                                .any(|variant| variant.filename() == name)
                        })
                    })
                {
                    report.cache.possibly_obsolete += 1;
                }
            }
        });
    });
    report.storage.incomplete |= !complete || !main_scan;
}

fn backup_storage(root: &Path, report: &mut Report) {
    let backups = root.join("backups");
    if !metadata(&backups).is_ok_and(|info| info.is_none_or(|info| info.is_dir())) {
        report.backups_checked = false;
        report.storage.incomplete = true;
        return;
    }
    for (kind, directory) in [
        (backups::Kind::Automatic, "automatic"),
        (backups::Kind::Preventive, "preventive"),
    ] {
        let mut summaries_read = true;
        let scanned = scan_directory(&backups.join(directory), |path, info| {
            let Some(name) = path
                .file_name()
                .and_then(|name| name.to_str())
                .filter(|_| info.is_file())
            else {
                return;
            };
            if directory == "preventive"
                && name
                    .strip_prefix("pre-schema-9-")
                    .or_else(|| name.strip_prefix("pre-schema-10-"))
                    .and_then(|name| name.strip_suffix(".sqlite3"))
                    .is_some_and(valid_key)
            {
                report.storage.other += info.len();
                return;
            }
            if !backups::generated_backup_name(name, directory) {
                return;
            }
            if kind == backups::Kind::Automatic {
                report.storage.automatic_backups += info.len();
            } else {
                report.storage.other += info.len();
            }
            match backups::read_summary(path) {
                Ok(summary) if summary.kind == kind => {
                    report.last_backup = report.last_backup.max(Some(summary.created_at))
                }
                _ => summaries_read = false,
            }
        });
        report.storage.incomplete |= !scanned;
        report.backups_checked &= scanned && summaries_read;
    }
}

pub fn inspect(root: &Path, repair: bool) -> Result<Report, Error> {
    let root = root.canonicalize().map_err(|_| Error::Unavailable)?;
    let mut report = Report::default();
    let mut assets = None;
    if let Some(connection) = open_read_only(&root) {
        report.integrity = Check::from_result(
            connection.query_row("PRAGMA integrity_check", [], |row| row.get::<_, String>(0)),
            |value| value == "ok",
        );
        let issues = relationship_issues(&connection);
        report.relationship_issues = issues.as_ref().ok().copied();
        report.relationships = Check::from_result(issues, |count| count == 0);
        report.series_count = connection
            .query_row("SELECT COUNT(*) FROM series", [], |row| row.get(0))
            .ok();
        report.content_count = connection
            .query_row("SELECT COUNT(*) FROM contents", [], |row| row.get(0))
            .ok();
        assets = references(&connection).ok();
        if let Ok(date) = backups::manual_success(&connection) {
            report.last_backup = date;
            report.backups_checked = true;
        }
    }

    report.references_checked = assets.is_some();
    let database_ready = report.integrity == Check::Ok
        && report.relationships == Check::Ok
        && report.references_checked;
    if repair && !database_ready {
        return Err(Error::DatabaseCheck);
    }
    if let Some(assets) = &assets {
        inspect_images(&root, assets, &mut report, repair);
    }
    report.can_regenerate = database_ready && report.cache.missing + report.cache.corrupt > 0;
    image_storage(&root, assets.as_ref(), &mut report);
    backup_storage(&root, &mut report);
    for name in [
        DATABASE_NAME,
        "database.sqlite3-wal",
        "database.sqlite3-shm",
        "database.sqlite3-journal",
        "library.lock",
    ] {
        match metadata(&root.join(name)) {
            Ok(Some(info)) if info.is_file() => {
                if name == "library.lock" {
                    report.storage.other += info.len();
                } else {
                    report.storage.database += info.len();
                }
            }
            Ok(None) => (),
            _ => report.storage.incomplete = true,
        }
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::infrastructure::database;
    use image::{DynamicImage, ImageFormat};
    use std::io::Cursor;
    use tempfile::tempdir;
    use uuid::Uuid;

    fn add_file(root: &Path, name: &str, bytes: &[u8]) -> String {
        let key = Uuid::new_v4().to_string();
        let dir = root.join("covers").join(&key);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join(name), bytes).unwrap();
        key
    }

    fn picture() -> Vec<u8> {
        let mut bytes = Cursor::new(Vec::new());
        DynamicImage::new_rgb8(600, 400)
            .write_to(&mut bytes, ImageFormat::Png)
            .unwrap();
        bytes.into_inner()
    }

    fn series(connection: &Connection, key: &str) {
        connection
            .execute(
                "INSERT INTO series(title, normalized_title, cover_key) VALUES ('QA', 'qa', ?1)",
                [key],
            )
            .unwrap();
    }

    #[test]
    fn reads_a_healthy_library_and_the_latest_backup_without_creating_folders() {
        let root = tempdir().unwrap();
        let connection = database::open(root.path()).unwrap();
        let initial = inspect(root.path(), false).unwrap();
        assert_eq!(initial.integrity, Check::Ok);
        assert_eq!(initial.relationships, Check::Ok);
        assert_eq!(initial.series_count, Some(0));
        assert_eq!(initial.content_count, Some(0));
        assert_eq!(initial.relationship_issues, Some(0));
        assert!(initial.backups_checked && initial.references_checked);
        assert!(!initial.storage.incomplete);
        assert!(!initial.can_regenerate);
        assert!(!root.path().join("covers").exists());
        assert!(!root.path().join("backups").exists());

        let automatic_date = "2026-01-01T12:00:00Z".parse().unwrap();
        backups::automatic(root.path(), automatic_date).unwrap();
        let report = inspect(root.path(), false).unwrap();
        assert_eq!(report.last_backup, Some(automatic_date));
        assert!(report.storage.automatic_backups > 0);
        let manual_date = "2026-01-02T12:00:00Z".parse().unwrap();
        backups::record_manual_success(root.path(), manual_date).unwrap();
        let report = inspect(root.path(), false).unwrap();
        assert_eq!(report.last_backup, Some(manual_date));
        assert_eq!(report.storage.other, 0);
        assert_eq!(
            report.storage.database,
            fs::metadata(root.path().join(DATABASE_NAME)).unwrap().len()
        );
        assert_eq!(database::schema_version(&connection).unwrap(), 10);
    }

    #[test]
    fn reports_relations_and_missing_active_sessions_without_repairing_sqlite() {
        let root = tempdir().unwrap();
        let connection = database::open(root.path()).unwrap();
        connection
            .pragma_update(None, "foreign_keys", false)
            .unwrap();
        connection.execute_batch(
            "INSERT INTO series (title, normalized_title) VALUES ('QA','qa');
             INSERT INTO contents (series_id, category_id, title, sort_order) VALUES (1,999,'Entry',0);
             DELETE FROM watch_sessions;",
        ).unwrap();
        drop(connection);
        let path = root.path().join(DATABASE_NAME);
        let before = fs::read(&path).unwrap();
        let report = inspect(root.path(), false).unwrap();
        assert_eq!(report.integrity, Check::Ok);
        assert_eq!(report.relationships, Check::Issues);
        assert_eq!(report.relationship_issues, Some(2));
        assert_eq!(report.content_count, Some(1));
        assert!(!report.can_regenerate);
        assert_eq!(
            inspect(root.path(), true).unwrap_err(),
            Error::DatabaseCheck
        );
        assert_eq!(fs::read(path).unwrap(), before);
    }

    #[test]
    fn distinguishes_missing_corrupt_and_inconsistent_originals_and_scans_partial_storage() {
        let root = tempdir().unwrap();
        let connection = database::open(root.path()).unwrap();
        series(&connection, &Uuid::new_v4().to_string());
        let corrupt = add_file(root.path(), ORIGINAL_FILE, b"not an image");
        series(&connection, &corrupt);
        series(&connection, "../not-a-managed-key");
        let banner = add_file(root.path(), BANNER_FILE, &picture());
        connection.execute(
            "INSERT INTO series(title, normalized_title, banner_key, banner_width, banner_height)
             VALUES ('Banner','banner',?1,800,400)",
            [&banner],
        ).unwrap();
        fs::write(root.path().join("backups"), b"not a directory").unwrap();
        let report = inspect(root.path(), false).unwrap();
        assert_eq!(report.originals.missing, 1);
        assert_eq!(report.originals.corrupt, 1);
        assert_eq!(report.originals.inconsistent, 2);
        assert_eq!(report.originals.valid, 0);
        assert!(report.storage.incomplete);
        assert!(!report.backups_checked);
        assert!(!report.can_regenerate);
        assert_eq!(inspect(root.path(), true).unwrap().cache.regenerated, 0);
    }

    #[test]
    fn regenerates_missing_and_invalid_variants_atomically_and_preserves_other_files() {
        let root = tempdir().unwrap();
        let connection = database::open(root.path()).unwrap();
        let bytes = picture();
        let key = add_file(root.path(), ORIGINAL_FILE, &bytes);
        series(&connection, &key);
        connection
            .execute(
                "INSERT INTO categories (name, normalized_name) VALUES ('QA', 'qa')",
                [],
            )
            .unwrap();
        connection.execute(
            "INSERT INTO contents (series_id, category_id, title, cover_key, sort_order) VALUES (1,1,'Entry',?1,0)",
            [&key],
        ).unwrap();
        drop(connection);
        let database_path = root.path().join(DATABASE_NAME);
        let database = fs::read(&database_path).unwrap();
        let asset = root.path().join("covers").join(&key);
        let thumbnail = asset.join(Variant::Thumbnail.filename());
        let detail = asset.join(Variant::Detail.filename());
        let legacy = asset.join(LEGACY_THUMBNAIL);
        let unrelated = asset.join("unrecognized.data");
        fs::write(&thumbnail, b"invalid checksum").unwrap();
        fs::write(&legacy, b"legacy").unwrap();
        fs::write(&unrelated, b"unknown").unwrap();

        let before = inspect(root.path(), false).unwrap();
        assert_eq!(before.originals.valid, 1);
        assert_eq!(before.storage.originals, bytes.len() as u64);
        assert_eq!(before.storage.optimized, 22);
        assert_eq!(before.cache.corrupt, 1);
        assert_eq!(before.cache.missing, 1);
        assert_eq!(before.cache.possibly_obsolete, 1);
        assert!(before.can_regenerate);
        assert_eq!(fs::read(&thumbnail).unwrap(), b"invalid checksum");
        assert!(!detail.exists());

        let after = inspect(root.path(), true).unwrap();
        assert_eq!(after.cache.ready, 2);
        assert_eq!(after.cache.regenerated, 2);
        assert_eq!(after.cache.failed, 0);
        assert!(!after.can_regenerate);
        assert!(images::valid_cache(fs::read(thumbnail).unwrap()));
        assert!(images::valid_cache(fs::read(detail).unwrap()));
        assert_eq!(fs::read(asset.join(ORIGINAL_FILE)).unwrap(), bytes);
        assert_eq!(fs::read(database_path).unwrap(), database);
        assert_eq!(fs::read(legacy).unwrap(), b"legacy");
        assert_eq!(fs::read(unrelated).unwrap(), b"unknown");
        assert_eq!(inspect(root.path(), true).unwrap().cache.regenerated, 0);
    }

    #[test]
    fn reports_an_unreadable_database_without_initializing_or_replacing_it() {
        let root = tempdir().unwrap();
        let file = root.path().join(DATABASE_NAME);
        fs::write(&file, b"not sqlite").unwrap();
        let report = inspect(root.path(), false).unwrap();
        assert_eq!(report.integrity, Check::Unavailable);
        assert_eq!(report.relationships, Check::Unavailable);
        assert!(!report.references_checked);
        assert_eq!(report.series_count, None);
        assert_eq!(
            inspect(root.path(), true).unwrap_err(),
            Error::DatabaseCheck
        );
        assert_eq!(fs::read(file).unwrap(), b"not sqlite");
    }
}
