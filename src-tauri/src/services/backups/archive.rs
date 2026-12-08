use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File},
    io::{self, Read, Write},
    path::{Path, PathBuf},
};

use chrono::{DateTime, Utc};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tempfile::{NamedTempFile, TempDir};
use zip::{CompressionMethod, ZipArchive, ZipWriter, write::SimpleFileOptions};

use crate::{
    domain::{normalize, valid_label},
    infrastructure::{
        covers::{
            BANNER_FILE, LEGACY_THUMBNAIL, ORIGINAL_FILE, banner_dimensions, managed_root,
            valid_key,
        },
        database::{self, DATABASE_NAME},
    },
};

use super::{BackupError, Result};

const MANIFEST: &str = "manifest.json";
const FILE_LIMIT: usize = 100_000;
const MANIFEST_LIMIT: u64 = 32 * 1024 * 1024;
const ARCHIVE_LIMIT: u64 = 64 * 1024 * 1024 * 1024;
const DATABASE_LIMIT: u64 = 8 * 1024 * 1024 * 1024;
const IMAGE_LIMIT: u64 = 12 * 1024 * 1024;
const ASSET_FILES: [&str; 1] = [ORIGINAL_FILE];
const BANNER_FILES: [&str; 1] = [BANNER_FILE];
type Assets = BTreeMap<String, &'static [&'static str]>;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Manual,
    Automatic,
    Preventive,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub created_at: DateTime<Utc>,
    pub schema_version: i32,
    pub kind: Kind,
    pub series_count: i64,
    pub content_count: i64,
    pub image_count: usize,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    application: String,
    format_version: u32,
    #[serde(flatten)]
    summary: Summary,
    files: BTreeMap<String, Record>,
}

#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
struct Record {
    size: u64,
    sha256: String,
}

pub struct Prepared {
    pub directory: TempDir,
    pub summary: Summary,
}

fn allowed_size(name: &str) -> Result<u64> {
    match name {
        DATABASE_NAME => Ok(DATABASE_LIMIT),
        MANIFEST => Ok(MANIFEST_LIMIT),
        other => {
            let mut parts = other.split('/');
            match (parts.next(), parts.next(), parts.next(), parts.next()) {
                (Some("covers"), Some(key), Some(file), None)
                    if valid_key(key)
                        && [ORIGINAL_FILE, BANNER_FILE, LEGACY_THUMBNAIL].contains(&file) =>
                {
                    Ok(IMAGE_LIMIT)
                }
                _ => Err(BackupError::UnsafePath),
            }
        }
    }
}

fn transfer(input: impl Read, mut output: impl Write, limit: u64) -> io::Result<Record> {
    let mut input = input.take(limit + 1);
    let mut hasher = Sha256::new();
    let mut buffer = [0; 64 * 1024];
    let mut size = 0;
    loop {
        let n = input.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        size += n as u64;
        if size > limit {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "entry size"));
        }
        hasher.update(&buffer[..n]);
        output.write_all(&buffer[..n])?;
    }
    let digits = b"0123456789abcdef";
    let mut sha256 = String::with_capacity(64);
    for byte in hasher.finalize() {
        sha256.push(char::from(digits[usize::from(byte >> 4)]));
        sha256.push(char::from(digits[usize::from(byte & 15)]));
    }
    Ok(Record { size, sha256 })
}

pub fn assets(connection: &Connection) -> Result<Assets> {
    let keys = connection
        .prepare(
            "SELECT cover_key FROM series WHERE cover_key IS NOT NULL
         UNION SELECT panorama_key FROM series WHERE panorama_key IS NOT NULL
         UNION SELECT cover_key FROM contents WHERE cover_key IS NOT NULL",
        )?
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut assets: Assets = keys
        .into_iter()
        .map(|key| (key, ASSET_FILES.as_slice()))
        .collect();
    let mut banners =
        connection.prepare("SELECT banner_key FROM series WHERE banner_key IS NOT NULL")?;
    for key in banners.query_map([], |row| row.get::<_, String>(0))? {
        if assets.insert(key?, &BANNER_FILES).is_some() {
            return Err(BackupError::InvalidDatabase);
        }
    }
    if assets.keys().any(|key| !valid_key(key)) {
        return Err(BackupError::InvalidDatabase);
    }
    Ok(assets)
}

fn asset_names(assets: &Assets) -> impl Iterator<Item = String> {
    assets
        .iter()
        .flat_map(|(key, files)| files.iter().map(move |name| format!("covers/{key}/{name}")))
}

fn snapshot_sources(
    root: &Path,
    snapshot: &Path,
    assets: &Assets,
) -> Result<Vec<(String, PathBuf)>> {
    let mut sources = vec![(DATABASE_NAME.into(), snapshot.into())];
    if !assets.is_empty() {
        let covers = managed_root(root).ok_or(BackupError::MissingImage)?;
        for name in asset_names(assets) {
            let path = covers.join(
                name.strip_prefix("covers/")
                    .ok_or(BackupError::UnsafePath)?,
            );
            if path.canonicalize().ok().as_ref() != Some(&path) || !path.is_file() {
                return Err(BackupError::MissingImage);
            }
            sources.push((name, path));
        }
    }
    Ok(sources)
}

fn counts(connection: &Connection) -> Result<(i64, i64)> {
    Ok(connection.query_row(
        "SELECT (SELECT COUNT(*) FROM series), (SELECT COUNT(*) FROM contents)",
        [],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?)
}

pub fn create(root: &Path, target: &Path, kind: Kind, now: DateTime<Utc>) -> Result<Summary> {
    let connection = database::open(root)?;
    let scratch = TempDir::new_in(root)?;
    let snapshot = scratch.path().join(DATABASE_NAME);
    connection.execute(
        "VACUUM INTO ?1",
        [snapshot.to_str().ok_or(BackupError::Io)?],
    )?;
    let source = database::open(scratch.path())?;
    let assets = assets(&source)?;
    let (series_count, content_count) = counts(&source)?;
    let summary = Summary {
        created_at: now,
        schema_version: database::schema_version(&source)?,
        kind,
        series_count,
        content_count,
        image_count: assets.len(),
    };
    let sources = snapshot_sources(root, &snapshot, &assets)?;
    if sources.len() >= FILE_LIMIT {
        return Err(BackupError::ArchiveLimit);
    }
    let mut stage = NamedTempFile::new_in(target.parent().ok_or(BackupError::Io)?)?;
    let mut writer = ZipWriter::new(stage.as_file_mut());
    let mut files = BTreeMap::new();
    let mut total = 0;
    for (name, path) in sources {
        let input = File::open(path)?;
        let limit = allowed_size(&name)?;
        let size = input.metadata()?.len();
        total += size;
        if size > limit || total > ARCHIVE_LIMIT {
            return Err(BackupError::ArchiveLimit);
        }
        let method = if name == DATABASE_NAME {
            CompressionMethod::Deflated
        } else {
            CompressionMethod::Stored
        };
        writer.start_file(
            &name,
            SimpleFileOptions::default()
                .compression_method(method)
                .large_file(size >= u64::from(u32::MAX)),
        )?;
        files.insert(name, transfer(input, &mut writer, limit)?);
    }
    writer.start_file(MANIFEST, SimpleFileOptions::default())?;
    serde_json::to_writer(
        &mut writer,
        &Manifest {
            application: "MyList".into(),
            format_version: 1,
            summary: summary.clone(),
            files,
        },
    )
    .map_err(|_| BackupError::Io)?;
    writer.finish()?.sync_all()?;
    let mut archive = read_zip(stage.reopen()?)?;
    let manifest = read_manifest(&mut archive)?;
    verify(&mut archive, &manifest, None)?;
    stage.persist(target).map_err(|_| BackupError::Io)?;
    Ok(summary)
}

fn read_zip(file: File) -> Result<ZipArchive<File>> {
    if file.metadata()?.len() > ARCHIVE_LIMIT + MANIFEST_LIMIT {
        return Err(BackupError::ArchiveLimit);
    }
    let mut archive = ZipArchive::new(file)?;
    if archive.len() > FILE_LIMIT {
        return Err(BackupError::ArchiveLimit);
    }
    archive.validate_header_consistency()?;
    Ok(archive)
}

fn read_manifest(archive: &mut ZipArchive<File>) -> Result<Manifest> {
    let mut entry = archive.by_name(MANIFEST)?;
    if entry.size() > MANIFEST_LIMIT || !entry.is_file() || entry.is_symlink() {
        return Err(BackupError::InvalidArchive);
    }
    let mut bytes = Vec::new();
    (&mut entry)
        .take(MANIFEST_LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| BackupError::InvalidArchive)?;
    if bytes.len() as u64 > MANIFEST_LIMIT {
        return Err(BackupError::ArchiveLimit);
    }
    let manifest: Manifest =
        serde_json::from_slice(&bytes).map_err(|_| BackupError::InvalidArchive)?;
    if manifest.application != "MyList"
        || manifest.format_version != 1
        || !(1..=database::latest_schema()).contains(&manifest.summary.schema_version)
    {
        return Err(BackupError::Incompatible);
    }
    Ok(manifest)
}

pub fn summary(path: &Path) -> Result<Summary> {
    Ok(read_manifest(&mut read_zip(File::open(path)?)?)?.summary)
}

fn verify(
    archive: &mut ZipArchive<File>,
    manifest: &Manifest,
    destination: Option<&Path>,
) -> Result<()> {
    if !manifest.files.contains_key(DATABASE_NAME) || archive.len() != manifest.files.len() + 1 {
        return Err(BackupError::InvalidArchive);
    }
    let mut seen = BTreeSet::new();
    let mut total = 0;
    for index in 0..archive.len() {
        let entry = archive.by_index(index)?;
        let name = entry.name()?.into_owned();
        let limit = allowed_size(&name)?;
        if !seen.insert(name.clone()) || !entry.is_file() || entry.is_symlink() {
            return Err(BackupError::UnsafePath);
        }
        if entry.size() > limit || entry.size() > ARCHIVE_LIMIT - total {
            return Err(BackupError::ArchiveLimit);
        }
        total += entry.size();
        if name == MANIFEST {
            continue;
        }
        let record = manifest
            .files
            .get(&name)
            .ok_or(BackupError::InvalidArchive)?;
        if record.size != entry.size() {
            return Err(BackupError::InvalidArchive);
        }
        let result = if let Some(root) = destination {
            let path = root.join(&name);
            fs::create_dir_all(path.parent().ok_or(BackupError::UnsafePath)?)?;
            transfer(entry, File::create_new(path)?, record.size)
        } else {
            transfer(entry, io::sink(), record.size)
        }
        .map_err(|error| {
            if error.kind() == io::ErrorKind::StorageFull {
                BackupError::Io
            } else {
                BackupError::InvalidArchive
            }
        })?;
        if result != *record {
            return Err(BackupError::InvalidArchive);
        }
    }
    Ok(())
}

type Schema = Vec<(String, String, String, String)>;

fn schema(connection: &Connection) -> rusqlite::Result<Schema> {
    connection
        .prepare(
            "SELECT type,name,tbl_name,sql FROM sqlite_schema
         WHERE name NOT GLOB 'sqlite_*' ORDER BY type,name",
        )?
        .query_map([], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
        })?
        .collect()
}

fn validate_database(path: &Path, version: i32) -> Result<()> {
    let database = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    database.pragma_update(None, "trusted_schema", false)?;
    let mut baseline = Connection::open_in_memory()?;
    database::migrate_to(&mut baseline, version)?;
    if database::schema_version(&database)? != version
        || schema(&database)? != schema(&baseline)?
        || database.query_row("PRAGMA integrity_check", [], |row| row.get::<_, String>(0))? != "ok"
        || database.prepare("PRAGMA foreign_key_check")?.exists([])?
    {
        return Err(BackupError::InvalidDatabase);
    }
    Ok(())
}

fn validate_media_links(connection: &Connection) -> Result<()> {
    let mut categories =
        connection.prepare("SELECT name, normalized_name FROM media_link_categories")?;
    for category in categories.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    })? {
        let (name, normalized_name) = category?;
        if !valid_label(&name, 60) || normalize(&name) != normalized_name {
            return Err(BackupError::InvalidDatabase);
        }
    }
    let mut links = connection.prepare("SELECT name, url FROM media_links")?;
    for link in links.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    })? {
        let (name, url) = link?;
        if !valid_label(&name, 200) || super::super::media_links::https_url(&url).is_err() {
            return Err(BackupError::InvalidDatabase);
        }
    }
    Ok(())
}

fn validate_banners(connection: &Connection, root: &Path) -> Result<()> {
    let mut query = connection.prepare(
        "SELECT banner_key, banner_width, banner_height FROM series WHERE banner_key IS NOT NULL",
    )?;
    for row in query.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get(1)?, row.get(2)?))
    })? {
        let (key, width, height) = row?;
        if banner_dimensions(root, &key) != Some((width, height)) {
            return Err(BackupError::InvalidDatabase);
        }
    }
    Ok(())
}

pub fn prepare(root: &Path, path: &Path) -> Result<Prepared> {
    let mut archive = read_zip(File::open(path)?)?;
    let manifest = read_manifest(&mut archive)?;
    let directory = TempDir::new_in(root)?;
    verify(&mut archive, &manifest, Some(directory.path()))?;
    validate_database(
        &directory.path().join(DATABASE_NAME),
        manifest.summary.schema_version,
    )
    .map_err(|_| BackupError::InvalidDatabase)?;
    let connection = database::open_staged(directory.path())?;
    super::super::preferences::prune_link_filters(&connection)
        .map_err(|_| BackupError::InvalidDatabase)?;
    super::super::preferences::access(directory.path(), None)
        .map_err(|_| BackupError::InvalidDatabase)?;
    validate_media_links(&connection)?;
    let assets = assets(&connection)?;
    let expected: BTreeSet<_> = asset_names(&assets).chain([DATABASE_NAME.into()]).collect();
    let legacy: BTreeSet<_> = assets
        .iter()
        .filter(|(_, files)| files.contains(&ORIGINAL_FILE))
        .map(|(key, _)| format!("covers/{key}/{LEGACY_THUMBNAIL}"))
        .collect();
    let (series, contents) = counts(&connection)?;
    if expected
        .iter()
        .any(|name| !manifest.files.contains_key(name))
        || manifest
            .files
            .keys()
            .any(|name| !expected.contains(name) && !legacy.contains(name))
        || assets.len() != manifest.summary.image_count
        || (series, contents)
            != (
                manifest.summary.series_count,
                manifest.summary.content_count,
            )
        || connection
            .prepare(
                "SELECT 1 FROM contents c WHERE NOT EXISTS (
           SELECT 1 FROM watch_sessions w WHERE w.content_id = c.id
         ) LIMIT 1",
            )?
            .exists([])?
    {
        return Err(BackupError::InvalidDatabase);
    }
    validate_banners(&connection, directory.path())?;
    Ok(Prepared {
        directory,
        summary: manifest.summary,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn fixture(root: &Path, version: i32, extra_sql: &str, images: &[(&str, &[u8])]) -> PathBuf {
        let database_path = root.join("fixture.sqlite3");
        let mut connection = Connection::open(&database_path).unwrap();
        database::migrate_to(&mut connection, version).unwrap();
        connection.execute_batch(
            "INSERT INTO series (title, normalized_title, favorite) VALUES ('Serie 1.0', 'serie 1.0', 1);
             INSERT INTO categories (name, normalized_name) VALUES ('Temporada', 'temporada');
             INSERT INTO contents (series_id, category_id, title, sort_order, rating_tenths)
             VALUES (1,1,'Piloto',0,80);
             UPDATE watch_sessions SET watched_episodes = 2, status = 'watching' WHERE content_id = 1;",
        ).unwrap();
        connection.execute_batch(extra_sql).unwrap();
        drop(connection);
        let archive_path = root.join("fixture.zip");
        let mut zip = ZipWriter::new(File::create(&archive_path).unwrap());
        zip.start_file(DATABASE_NAME, SimpleFileOptions::default())
            .unwrap();
        let record =
            transfer(File::open(database_path).unwrap(), &mut zip, DATABASE_LIMIT).unwrap();
        let mut files = BTreeMap::from([(DATABASE_NAME.into(), record)]);
        for &(name, bytes) in images {
            zip.start_file(name, SimpleFileOptions::default()).unwrap();
            files.insert(
                name.to_owned(),
                transfer(bytes, &mut zip, IMAGE_LIMIT).unwrap(),
            );
        }
        zip.start_file(MANIFEST, SimpleFileOptions::default())
            .unwrap();
        serde_json::to_writer(
            &mut zip,
            &Manifest {
                application: "MyList".into(),
                format_version: 1,
                summary: Summary {
                    created_at: Utc::now(),
                    schema_version: version,
                    kind: Kind::Manual,
                    series_count: 1,
                    content_count: 1,
                    image_count: usize::from(!images.is_empty()),
                },
                files,
            },
        )
        .unwrap();
        zip.finish().unwrap();
        archive_path
    }

    #[test]
    fn restores_a_v1_zip_with_schema_six_and_migrates_only_the_staged_database() {
        let temp = tempdir().unwrap();
        let path = fixture(temp.path(), 6, "", &[]);
        let original = fs::read(&path).unwrap();
        let destination = temp.path().join("destination");
        database::open(&destination).unwrap();
        let prepared = prepare(&destination, &path).unwrap();
        assert_eq!(prepared.summary.schema_version, 6);
        super::super::restore(&destination, prepared).unwrap();
        let connection = database::open(&destination).unwrap();
        let data = crate::repositories::content::list(&connection, 1).unwrap();
        assert_eq!(data.items[0].watch.session.watched_episodes, 2);
        assert_eq!(data.items[0].watch.rating_tenths, Some(80));
        assert!(data.items[0].media_links.is_empty() && data.media_link_categories.is_empty());
        assert_eq!(fs::read(path).unwrap(), original);
    }

    #[test]
    fn restores_a_schema_seven_zip_with_media_links_and_no_banner_assets() {
        let temp = tempdir().unwrap();
        let path = fixture(
            temp.path(),
            7,
            "INSERT INTO media_link_categories VALUES (1,'OP','op');
             INSERT INTO media_links VALUES (1,1,1,'Tema','https://example.com/op',0);",
            &[],
        );
        let destination = temp.path().join("destination");
        database::open(&destination).unwrap();
        let prepared = prepare(&destination, &path).unwrap();
        assert_eq!(prepared.summary.schema_version, 7);
        super::super::restore(&destination, prepared).unwrap();
        let connection = database::open(&destination).unwrap();
        let restored = crate::repositories::content::list(&connection, 1).unwrap();
        assert_eq!(
            restored.items[0].media_links[0].url,
            "https://example.com/op"
        );
        assert!(
            crate::repositories::catalog(&connection).unwrap().series[0]
                .banner
                .is_none()
        );
        assert_eq!(database::schema_version(&connection).unwrap(), 10);
    }

    #[test]
    fn restores_schema_eight_without_counting_archived_episodes() {
        let temp = tempdir().unwrap();
        let path = fixture(
            temp.path(),
            8,
            "INSERT INTO watch_sessions (content_id, watched_episodes, status, completed, active)
             VALUES (1, 24, 'finished', 1, 0);
             INSERT INTO media_link_categories VALUES (1,'OP','op');
             INSERT INTO media_links VALUES (12,1,1,'Tema','https://example.com/',0);",
            &[],
        );
        let original = fs::read(&path).unwrap();
        let root = temp.path().join("destination");
        database::open(&root).unwrap();
        let backup = prepare(&root, &path).unwrap();
        super::super::restore(&root, backup).unwrap();
        let connection = database::open(&root).unwrap();
        let entry = crate::repositories::content::list(&connection, 1)
            .unwrap()
            .items
            .remove(0);
        assert_eq!(entry.watch.session.watched_episodes, 2);
        assert!(!entry.media_links[0].favorite);
        let stats =
            serde_json::to_value(crate::services::insights::statistics(&root).unwrap()).unwrap();
        assert_eq!(stats["totalEpisodes"], 2);
        assert_eq!(fs::read(path).unwrap(), original);
    }

    #[test]
    fn restores_schema_nine_with_empty_history_and_rejects_orphan_history_in_schema_ten() {
        let temp = tempdir().unwrap();
        let zip = fixture(
            temp.path(),
            9,
            "INSERT INTO media_link_categories VALUES (1,'OP','op');
             INSERT INTO media_links(id,content_id,category_id,name,url,sort_order)
             VALUES (12,1,1,'Anterior','https://example.com/',0);",
            &[],
        );
        let store = temp.path().join("destination");
        database::open(&store).unwrap();
        super::super::restore(&store, prepare(&store, &zip).unwrap()).unwrap();
        let conn = database::open(&store).unwrap();
        assert_eq!(
            crate::repositories::media_links::url(&conn, 12).unwrap(),
            "https://example.com/"
        );
        assert!(
            crate::repositories::media_links::recency(&conn)
                .unwrap()
                .is_empty()
        );

        let malformed = tempdir().unwrap();
        let zip = fixture(
            malformed.path(),
            10,
            "PRAGMA foreign_keys=OFF; INSERT INTO media_link_recency VALUES (998,1700000000000);",
            &[],
        );
        assert!(matches!(
            prepare(&store, &zip),
            Err(BackupError::InvalidDatabase)
        ));
    }

    #[test]
    fn rejects_a_zip_with_a_malformed_https_link_even_if_its_hash_and_schema_are_valid() {
        let temp = tempdir().unwrap();
        let path = fixture(
            temp.path(),
            7,
            "INSERT INTO media_link_categories VALUES (1,'OP','op');
             INSERT INTO media_links VALUES (1,1,1,'Tema','https://',0);",
            &[],
        );
        assert!(matches!(
            prepare(temp.path(), &path),
            Err(BackupError::InvalidDatabase)
        ));
    }

    #[test]
    fn restores_legacy_original_and_thumbnail_without_changing_the_zip() {
        use image::{DynamicImage, ImageFormat};
        use std::io::Cursor;

        let temp = tempdir().unwrap();
        let destination = temp.path().join("destination");
        database::open(&destination).unwrap();
        let mut original = Cursor::new(Vec::new());
        let mut thumbnail = Cursor::new(Vec::new());
        let image = DynamicImage::new_rgb8(640, 100);
        image.write_to(&mut original, ImageFormat::Png).unwrap();
        image
            .thumbnail(360, 540)
            .write_to(&mut thumbnail, ImageFormat::WebP)
            .unwrap();
        let path = fixture(
            temp.path(),
            6,
            "UPDATE series SET cover_key='84cb41c5-7722-43a6-b7d4-13372cd7a134' WHERE id=1;",
            &[
                (
                    "covers/84cb41c5-7722-43a6-b7d4-13372cd7a134/original",
                    original.get_ref(),
                ),
                (
                    "covers/84cb41c5-7722-43a6-b7d4-13372cd7a134/thumbnail.webp",
                    thumbnail.get_ref(),
                ),
            ],
        );
        let zip = fs::read(&path).unwrap();
        let prepared = prepare(&destination, &path).unwrap();
        super::super::restore(&destination, prepared).unwrap();
        let catalog = crate::repositories::catalog(&database::open(&destination).unwrap()).unwrap();
        let key = catalog.series[0].cover_key.as_deref().unwrap();
        assert_ne!(key, "84cb41c5-7722-43a6-b7d4-13372cd7a134");
        assert_eq!(
            crate::infrastructure::covers::original(&destination, key).as_ref(),
            Some(original.get_ref())
        );
        assert_eq!(fs::read(path).unwrap(), zip);
    }
}
