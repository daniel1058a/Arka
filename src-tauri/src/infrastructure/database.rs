use std::{fs, path::Path, sync::Mutex, time::Duration};

use rusqlite::{Connection, TransactionBehavior};

pub(crate) const DATABASE_NAME: &str = "database.sqlite3";
const MIGRATIONS: &[(i32, &str)] = &[
    (1, include_str!("../../migrations/0001_settings.sql")),
    (2, include_str!("../../migrations/0002_catalog.sql")),
    (3, include_str!("../../migrations/0003_contents.sql")),
    (4, include_str!("../../migrations/0004_watch.sql")),
    (5, include_str!("../../migrations/0005_series_detail.sql")),
    (6, include_str!("../../migrations/0006_watch_activity.sql")),
    (7, include_str!("../../migrations/0007_media_links.sql")),
    (8, include_str!("../../migrations/0008_home_banners.sql")),
    (
        9,
        include_str!("../../migrations/0009_links_and_current_progress.sql"),
    ),
    (
        10,
        include_str!("../../migrations/0010_media_link_recency.sql"),
    ),
];
static UPGRADE: Mutex<()> = Mutex::new(());

#[derive(Debug, PartialEq, Eq)]
pub enum DatabaseError {
    CreateDirectory,
    Open,
    Configure,
    ReadSchema,
    UnsupportedSchema,
    UpgradeBackup,
    Migrate,
}

pub fn open(data_dir: &Path) -> Result<Connection, DatabaseError> {
    open_inner(data_dir, true)
}

pub(crate) fn open_staged(data_dir: &Path) -> Result<Connection, DatabaseError> {
    open_inner(data_dir, false)
}

fn open_inner(data_dir: &Path, protect_upgrade: bool) -> Result<Connection, DatabaseError> {
    fs::create_dir_all(data_dir).map_err(|_| DatabaseError::CreateDirectory)?;
    let mut connection =
        Connection::open(data_dir.join(DATABASE_NAME)).map_err(|_| DatabaseError::Open)?;
    connection
        .busy_timeout(Duration::from_secs(5))
        .map_err(|_| DatabaseError::Configure)?;
    connection
        .pragma_update(None, "foreign_keys", true)
        .map_err(|_| DatabaseError::Configure)?;
    if schema_version(&connection)? != latest_schema() {
        let _upgrade = UPGRADE.lock().map_err(|_| DatabaseError::Migrate)?;
        if protect_upgrade {
            match schema_version(&connection)? {
                4..=8 => backup_before_upgrade(&connection, data_dir, 9)?,
                9 => backup_before_upgrade(&connection, data_dir, 10)?,
                _ => {}
            }
        }
        migrate(&mut connection)?;
    }
    Ok(connection)
}

fn backup_before_upgrade(
    connection: &Connection,
    root: &Path,
    target_schema: i32,
) -> Result<(), DatabaseError> {
    let failure = |_| DatabaseError::UpgradeBackup;
    let mut folder = root.canonicalize().map_err(failure)?;
    for component in ["backups", "preventive"] {
        folder.push(component);
        match fs::create_dir(&folder) {
            Ok(()) => (),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => (),
            Err(_) => return Err(DatabaseError::UpgradeBackup),
        }
        if !folder.is_dir() || folder.canonicalize().map_err(failure)? != folder {
            return Err(DatabaseError::UpgradeBackup);
        }
    }
    let snapshot = tempfile::NamedTempFile::new_in(&folder).map_err(failure)?;
    {
        let mut destination =
            Connection::open(snapshot.path()).map_err(|_| DatabaseError::UpgradeBackup)?;
        let backup = rusqlite::backup::Backup::new(connection, &mut destination)
            .map_err(|_| DatabaseError::UpgradeBackup)?;
        if backup.step(-1).map_err(|_| DatabaseError::UpgradeBackup)?
            != rusqlite::backup::StepResult::Done
        {
            return Err(DatabaseError::UpgradeBackup);
        }
    }
    snapshot.as_file().sync_all().map_err(failure)?;
    let name = format!(
        "pre-schema-{target_schema}-{}.sqlite3",
        uuid::Uuid::new_v4()
    );
    snapshot
        .persist_noclobber(folder.join(name))
        .map_err(|_| DatabaseError::UpgradeBackup)?;
    Ok(())
}

pub fn schema_version(connection: &Connection) -> Result<i32, DatabaseError> {
    connection
        .pragma_query_value(None, "user_version", |row| row.get(0))
        .map_err(|_| DatabaseError::ReadSchema)
}

fn migrate(connection: &mut Connection) -> Result<(), DatabaseError> {
    let latest = latest_schema();
    let current = schema_version(connection)?;
    if !(0..=latest).contains(&current) {
        return Err(DatabaseError::UnsupportedSchema);
    }
    if current == latest {
        return Ok(());
    }

    migrate_to(connection, latest)
}

pub(crate) fn latest_schema() -> i32 {
    MIGRATIONS
        .last()
        .expect("Se requiere una migración inicial")
        .0
}

pub(crate) fn migrate_to(connection: &mut Connection, latest: i32) -> Result<(), DatabaseError> {
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|_| DatabaseError::Migrate)?;
    // Otra instancia puede haber migrado la base antes de adquirir el bloqueo.
    let current = schema_version(&transaction)?;
    if !(0..=latest).contains(&current) {
        return Err(DatabaseError::UnsupportedSchema);
    }
    for &(version, sql) in MIGRATIONS
        .iter()
        .filter(|(version, _)| *version > current && *version <= latest)
    {
        transaction
            .execute_batch(sql)
            .map_err(|_| DatabaseError::Migrate)?;
        transaction
            .pragma_update(None, "user_version", version)
            .map_err(|_| DatabaseError::Migrate)?;
    }
    transaction.commit().map_err(|_| DatabaseError::Migrate)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn upgrades_nine_with_a_verified_preventive_snapshot_and_empty_recency() {
        use crate::infrastructure::covers;
        use crate::repositories::media_links;
        use rusqlite::types::Value;
        use sha2::{Digest, Sha256};
        let root = tempdir().unwrap();
        let cover_key = "cfc21539-d2c4-4c94-bbf0-4e72d8ec75ad";
        let cover = root
            .path()
            .join("covers")
            .join(cover_key)
            .join(covers::ORIGINAL_FILE);
        fs::create_dir_all(cover.parent().unwrap()).unwrap();
        fs::write(&cover, include_bytes!("../../icons/32x32.png")).unwrap();
        let cover_hash = Sha256::digest(fs::read(&cover).unwrap());
        let mut original = Connection::open(root.path().join(DATABASE_NAME)).unwrap();
        migrate_to(&mut original, 9).unwrap();
        original.execute_batch(
            r#"INSERT INTO series(title,normalized_title,favorite) VALUES ('Órbita','orbita',1);
               INSERT INTO genres VALUES (2,'Ciencia ficción','ciencia ficcion');
               INSERT INTO series_genres VALUES (1,2);
               INSERT INTO categories VALUES (1,'Película','pelicula');
               INSERT INTO contents(id,series_id,category_id,title,sort_order,rating_tenths,total_episodes)
                 VALUES (3,1,1,'Inicio',7,93,12);
               UPDATE watch_sessions SET status='watching', watched_episodes=4 WHERE content_id=3;
               INSERT INTO media_link_categories VALUES (2,'OP','op');
               INSERT INTO media_links(id,content_id,category_id,name,url,sort_order,favorite,global_order)
                 VALUES (11,3,2,'Tema','https://example.com/a',9,1,14);
               INSERT INTO settings VALUES ('catalog.preferences.v1','{"theme":"light","linkViews":{"series":{"sortBy":"count_desc"}}}');"#,
        ).unwrap();
        original
            .execute("UPDATE series SET cover_key = ?1 WHERE id = 1", [cover_key])
            .unwrap();
        let stored_rows = |connection: &Connection| {
            [
                "SELECT * FROM series ORDER BY id",
                "SELECT * FROM genres ORDER BY id",
                "SELECT * FROM series_genres ORDER BY series_id, genre_id",
                "SELECT * FROM categories ORDER BY id",
                "SELECT * FROM contents ORDER BY id",
                "SELECT * FROM watch_sessions ORDER BY id",
                "SELECT * FROM media_link_categories ORDER BY id",
                "SELECT * FROM media_links ORDER BY id",
                "SELECT * FROM settings ORDER BY key",
            ]
            .map(|sql| {
                let mut statement = connection.prepare(sql).unwrap();
                let columns = statement.column_count();
                statement
                    .query_map([], |row| {
                        (0..columns)
                            .map(|column| row.get::<_, Value>(column))
                            .collect::<rusqlite::Result<Vec<_>>>()
                    })
                    .unwrap()
                    .collect::<rusqlite::Result<Vec<_>>>()
                    .unwrap()
            })
        };
        let rows_before = stored_rows(&original);
        let links = serde_json::to_value(media_links::global(&original).unwrap()).unwrap();
        let settings = |connection: &Connection| {
            connection
                .query_row(
                    "SELECT value FROM settings WHERE key = 'catalog.preferences.v1'",
                    [],
                    |row| row.get::<_, String>(0),
                )
                .unwrap()
        };
        let settings_before = settings(&original);
        drop(original);

        let upgraded = open(root.path()).unwrap();
        assert_eq!(schema_version(&upgraded).unwrap(), 10);
        assert_eq!(stored_rows(&upgraded), rows_before);
        let associated_key: String = upgraded
            .query_row("SELECT cover_key FROM series WHERE id = 1", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(
            Sha256::digest(covers::original(root.path(), &associated_key).unwrap()),
            cover_hash
        );
        assert_eq!(
            upgraded
                .query_row("PRAGMA integrity_check", [], |row| row.get::<_, String>(0))
                .unwrap(),
            "ok"
        );
        assert!(media_links::recency(&upgraded).unwrap().is_empty());
        assert_eq!(
            serde_json::to_value(media_links::global(&upgraded).unwrap()).unwrap(),
            links
        );
        assert_eq!(settings(&upgraded), settings_before);
        assert!(
            !upgraded
                .prepare("PRAGMA foreign_key_check")
                .unwrap()
                .exists([])
                .unwrap()
        );
        let preventive = root.path().join("backups/preventive");
        let entries = fs::read_dir(&preventive)
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        assert_eq!(entries.len(), 1);
        assert!(
            entries[0]
                .file_name()
                .to_string_lossy()
                .starts_with("pre-schema-10-")
        );
        let snapshot = Connection::open(entries[0].path()).unwrap();
        assert_eq!(schema_version(&snapshot).unwrap(), 9);
        assert_eq!(stored_rows(&snapshot), rows_before);
        assert!(
            !snapshot
                .prepare("PRAGMA foreign_key_check")
                .unwrap()
                .exists([])
                .unwrap()
        );
        assert_eq!(
            serde_json::to_value(media_links::global(&snapshot).unwrap()).unwrap(),
            links
        );
        assert_eq!(settings(&snapshot), settings_before);
        assert_eq!(
            snapshot
                .query_row("PRAGMA integrity_check", [], |row| row.get::<_, String>(0))
                .unwrap(),
            "ok"
        );
        open(root.path()).unwrap();
        assert_eq!(fs::read_dir(preventive).unwrap().count(), 1);
    }

    #[test]
    fn rolls_back_schema_ten_when_its_index_cannot_be_created() {
        let root = tempdir().unwrap();
        let path = root.path().join(DATABASE_NAME);
        let mut original = Connection::open(&path).unwrap();
        migrate_to(&mut original, 9).unwrap();
        original
            .execute_batch("CREATE INDEX media_link_recency_latest ON media_links(name);")
            .unwrap();
        drop(original);
        assert_eq!(open(root.path()).unwrap_err(), DatabaseError::Migrate);
        let failed = Connection::open(&path).unwrap();
        assert_eq!(schema_version(&failed).unwrap(), 9);
        assert!(
            !failed
                .prepare("SELECT 1 FROM sqlite_schema WHERE name='media_link_recency'")
                .unwrap()
                .exists([])
                .unwrap()
        );
        let backup = fs::read_dir(root.path().join("backups/preventive"))
            .unwrap()
            .next()
            .unwrap()
            .unwrap();
        assert_eq!(
            schema_version(&Connection::open(backup.path()).unwrap()).unwrap(),
            9
        );
        failed
            .execute_batch("DROP INDEX media_link_recency_latest;")
            .unwrap();
        assert_eq!(schema_version(&open(root.path()).unwrap()).unwrap(), 10);
    }

    #[test]
    fn keeps_current_progress_and_copies_legacy_history_before_migrating() {
        let root = tempdir().unwrap();
        let path = root.path().join(DATABASE_NAME);
        let mut legacy = Connection::open(path).unwrap();
        migrate_to(&mut legacy, 8).unwrap();
        legacy.execute_batch(
            "INSERT INTO series (title, normalized_title) VALUES ('Serie','serie');
             INSERT INTO categories (name, normalized_name) VALUES ('Corto','corto');
             INSERT INTO contents (series_id, category_id, title, sort_order, total_episodes, rating_tenths)
             VALUES (1,1,'Parte',0,3,95);
             UPDATE watch_sessions SET active=0, status='finished', completed=1, watched_episodes=3;
             INSERT INTO watch_sessions (content_id,status,completed,watched_episodes,started_on,finished_on,activity_at)
             VALUES (1,'finished',1,3,'2026-01-03','2026-01-04','2026-01-04T00:00:00.000Z');
             INSERT INTO media_link_categories VALUES (1,'OP','op');
             INSERT INTO media_links VALUES (7,1,1,'Tema','https://example.com/',0);",
        ).unwrap();
        drop(legacy);

        let connection = open(root.path()).unwrap();
        assert_eq!(schema_version(&connection).unwrap(), 10);
        let content = crate::repositories::content::list(&connection, 1)
            .unwrap()
            .items
            .remove(0);
        assert_eq!(content.watch.session.id, 2);
        assert_eq!(
            content.watch.session.status,
            crate::domain::watch::Status::Finished
        );
        assert_eq!(content.watch.session.watched_episodes, 3);
        assert_eq!(
            content.watch.session.finished_on.as_deref(),
            Some("2026-01-04")
        );
        assert_eq!(content.watch.total_episodes, Some(3));
        assert_eq!(content.watch.rating_tenths, Some(95));
        let links = crate::repositories::media_links::global(&connection).unwrap();
        assert_eq!(
            (
                links[0].link.id,
                links[0].link.favorite,
                links[0].global_order
            ),
            (7, false, 7)
        );
        assert!(links[0].created_at.is_none() && links[0].updated_at.is_none());
        assert_eq!(
            connection
                .query_row("SELECT COUNT(*) FROM watch_sessions", [], |row| row
                    .get::<_, i64>(0))
                .unwrap(),
            1
        );

        let folder = root.path().join("backups/preventive");
        let snapshot = fs::read_dir(&folder)
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        let snapshot = Connection::open(snapshot).unwrap();
        assert_eq!(schema_version(&snapshot).unwrap(), 8);
        assert_eq!(
            snapshot
                .query_row("SELECT COUNT(*) FROM watch_sessions", [], |row| row
                    .get::<_, i64>(0))
                .unwrap(),
            2
        );
        open(root.path()).unwrap();
        assert_eq!(fs::read_dir(folder).unwrap().count(), 1);
    }

    #[test]
    fn stops_the_upgrade_if_the_preventive_copy_cannot_be_saved() {
        for previous in [8, 9] {
            let root = tempdir().unwrap();
            let path = root.path().join(DATABASE_NAME);
            let mut legacy = Connection::open(&path).unwrap();
            migrate_to(&mut legacy, previous).unwrap();
            drop(legacy);
            fs::write(root.path().join("backups"), b"blocked").unwrap();
            assert_eq!(open(root.path()).unwrap_err(), DatabaseError::UpgradeBackup);
            assert_eq!(
                schema_version(&Connection::open(path).unwrap()).unwrap(),
                previous
            );
        }
    }

    #[test]
    fn upgrades_version_seven_and_preserves_media_links_with_empty_banner() {
        let temporary = tempdir().unwrap();
        let mut connection = Connection::open(temporary.path().join(DATABASE_NAME)).unwrap();
        migrate_to(&mut connection, 7).unwrap();
        connection.execute_batch(
            "INSERT INTO series (title, normalized_title, cover_key, panorama_key) VALUES ('Serie','serie','cover','panorama');
             INSERT INTO categories (name, normalized_name) VALUES ('Temporada','temporada');
             INSERT INTO contents (series_id, category_id, title, sort_order) VALUES (1,1,'Piloto',0);
             INSERT INTO media_link_categories VALUES (1,'OP','op');
             INSERT INTO media_links VALUES (1,1,1,'Tema','https://example.com/op',0);",
        ).unwrap();
        drop(connection);
        let connection = open(temporary.path()).unwrap();
        assert_eq!(schema_version(&connection).unwrap(), 10);
        let series = crate::repositories::catalog(&connection)
            .unwrap()
            .series
            .remove(0);
        assert_eq!(series.cover_key.as_deref(), Some("cover"));
        assert_eq!(series.panorama_key.as_deref(), Some("panorama"));
        assert!(series.banner.is_none());
        assert!(
            connection
                .execute("UPDATE series SET banner_x = 25 WHERE id = 1", [])
                .is_err()
        );
        let contents = crate::repositories::content::list(&connection, series.id).unwrap();
        assert_eq!(contents.items[0].media_links[0].name, "Tema");
        assert!(
            !connection
                .prepare("PRAGMA foreign_key_check")
                .unwrap()
                .exists([])
                .unwrap()
        );
    }

    #[test]
    fn upgrades_version_six_without_predefined_media_categories_or_changes_to_existing_rows() {
        let temp = tempdir().unwrap();
        let mut connection = Connection::open(temp.path().join(DATABASE_NAME)).unwrap();
        migrate_to(&mut connection, 6).unwrap();
        connection.execute_batch(
            "INSERT INTO series (id, title, normalized_title, cover_key) VALUES (9, 'Serie', 'serie', 'poster');
             INSERT INTO categories (id, name, normalized_name) VALUES (8, 'Temporada', 'temporada');
             INSERT INTO contents (id, series_id, category_id, title, sort_order, rating_tenths)
             VALUES (7, 9, 8, 'Parte', 0, 85);
             UPDATE watch_sessions SET watched_episodes = 2, status = 'watching' WHERE content_id = 7;",
        ).unwrap();
        connection
            .execute("INSERT INTO settings VALUES ('test', 'true')", [])
            .unwrap();
        drop(connection);
        let connection = open(temp.path()).unwrap();
        assert_eq!(schema_version(&connection).unwrap(), 10);
        let series = crate::repositories::catalog(&connection)
            .unwrap()
            .series
            .remove(0);
        assert_eq!(series.id, 9);
        assert_eq!(series.cover_key.as_deref(), Some("poster"));
        assert_eq!(series.rating_average, Some(8.5));
        let contents = crate::repositories::content::list(&connection, 9).unwrap();
        let item = &contents.items[0];
        assert_eq!(
            (
                item.id,
                item.category_id,
                item.watch.session.watched_episodes
            ),
            (7, 8, 2)
        );
        assert!(item.media_links.is_empty());
        assert!(contents.media_link_categories.is_empty());
        assert_eq!(
            connection
                .query_row("SELECT value FROM settings WHERE key = 'test'", [], |row| {
                    row.get::<_, String>(0)
                })
                .unwrap(),
            "true"
        );
        assert!(
            !connection
                .prepare("PRAGMA foreign_key_check")
                .unwrap()
                .exists([])
                .unwrap()
        );
    }

    #[test]
    fn upgrades_version_five_with_legacy_activity_and_preserved_watch_state() {
        let temp = tempdir().unwrap();
        let connection = Connection::open(temp.path().join(DATABASE_NAME)).unwrap();
        for (_, sql) in &MIGRATIONS[..5] {
            connection.execute_batch(sql).unwrap();
        }
        connection.execute_batch(
            "PRAGMA user_version = 5;
             INSERT INTO series (title, normalized_title, description) VALUES ('Serie', 'serie', 'Descripción');
             INSERT INTO categories (name, normalized_name) VALUES ('Corto', 'corto');
             INSERT INTO contents (series_id, category_id, title, sort_order, updated_at)
             VALUES (1, 1, 'Parte', 0, '2025-01-01T00:00:00.000Z');
             UPDATE watch_sessions SET watched_episodes = 2, status = 'watching' WHERE content_id = 1;",
        ).unwrap();
        drop(connection);
        let connection = open(temp.path()).unwrap();
        let activity: (String, i64, String) = connection
            .query_row(
                "SELECT activity_at, watched_episodes, status FROM watch_sessions",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(
            activity,
            ("2025-01-01T00:00:00.000Z".into(), 2, "watching".into())
        );
        assert_eq!(schema_version(&connection).unwrap(), 10);
        assert_eq!(
            crate::repositories::catalog(&connection).unwrap().series[0].description,
            "Descripción"
        );
    }

    #[test]
    fn upgrades_version_four_preserving_series_relationships_and_preferences() {
        let temp = tempdir().unwrap();
        let connection = Connection::open(temp.path().join(DATABASE_NAME)).unwrap();
        for (_, sql) in &MIGRATIONS[..4] {
            connection.execute_batch(sql).unwrap();
        }
        connection.execute_batch(
            r#"PRAGMA user_version = 4;
             INSERT INTO series (title, normalized_title, cover_key, favorite) VALUES ('Serie', 'serie', 'original', 1);
             INSERT INTO genres (name, normalized_name) VALUES ('Drama', 'drama');
             INSERT INTO series_genres VALUES (1, 1);
             INSERT INTO categories (name, normalized_name) VALUES ('Película', 'pelicula');
             INSERT INTO contents (series_id, category_id, title, rating_tenths, sort_order)
             VALUES (1, 1, 'Parte', 90, 2);
             UPDATE watch_sessions SET watched_episodes = 3, status = 'watching' WHERE content_id = 1;
             INSERT INTO settings VALUES ('catalog.preferences.v1',
                '{"theme":"light","coverSize":"large","genreIds":[1],"contentFilters":{"1":{"categoryId":1,"status":"watching"}}}');"#,
        ).unwrap();
        drop(connection);

        let connection = open(temp.path()).unwrap();
        assert_eq!(schema_version(&connection).unwrap(), 10);
        let catalog = crate::repositories::catalog(&connection).unwrap();
        let series = &catalog.series[0];
        assert_eq!(series.cover_key.as_deref(), Some("original"));
        assert!(series.description.is_empty() && series.panorama_key.is_none());
        assert!(series.favorite);
        assert_eq!(series.genre_ids, [1]);
        assert_eq!(series.rating_average, Some(9.0));
        let content = crate::repositories::content::list(&connection, 1).unwrap();
        assert_eq!(content.items[0].watch.session.watched_episodes, 3);
        let preferences = crate::services::preferences::access(temp.path(), None).unwrap();
        let preferences = serde_json::to_value(preferences).unwrap();
        assert_eq!(preferences["theme"], "dark");
        assert_eq!(preferences["coverSize"], "large");
        assert_eq!(preferences["genreIds"][0], 1);
        assert_eq!(preferences["contentFilters"]["1"]["categoryId"], 1);
        assert_eq!(preferences["contentFilters"]["1"]["status"], "watching");
        assert!(
            !connection
                .prepare("PRAGMA foreign_key_check")
                .unwrap()
                .exists([])
                .unwrap()
        );
    }

    #[test]
    fn upgrades_version_three_with_one_initial_session_per_content() {
        let temp = tempdir().unwrap();
        let connection = Connection::open(temp.path().join(DATABASE_NAME)).unwrap();
        for (_, sql) in &MIGRATIONS[..3] {
            connection.execute_batch(sql).unwrap();
        }
        connection.execute_batch(
            "PRAGMA user_version = 3;
             INSERT INTO series (title, normalized_title) VALUES ('Serie', 'serie');
             INSERT INTO categories (name, normalized_name) VALUES ('Corto', 'corto');
             INSERT INTO contents (series_id, category_id, title, cover_key, description, opinion, release_year, sort_order)
             VALUES (1, 1, 'Segundo', 'existing', 'Descripción', 'Opinión', 2024, 5), (1, 1, 'Primero', NULL, '', '', NULL, 0);",
        ).unwrap();
        drop(connection);
        let connection = open(temp.path()).unwrap();
        let items = crate::repositories::content::list(&connection, 1)
            .unwrap()
            .items;
        assert_eq!(items[0].title, "Primero");
        assert_eq!(items[1].description, "Descripción");
        assert_eq!(items[1].opinion, "Opinión");
        assert_eq!(items[1].cover_key.as_deref(), Some("existing"));
        assert_eq!(items[1].release_year, Some(2024));
        for item in &items {
            assert_eq!(
                item.watch.session.status,
                crate::domain::watch::Status::ToWatch
            );
            assert_eq!(item.watch.session.watched_episodes, 0);
            assert!(item.watch.total_episodes.is_none() && item.watch.rating_tenths.is_none());
        }
        drop(connection);
        let reopened = open(temp.path()).unwrap();
        let count: i64 = reopened
            .query_row("SELECT COUNT(*) FROM watch_sessions", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 2);
    }

    #[test]
    fn upgrades_version_two_preserving_catalog_and_favorites() {
        let temp = tempdir().unwrap();
        let connection = Connection::open(temp.path().join(DATABASE_NAME)).unwrap();
        for (_, sql) in &MIGRATIONS[..2] {
            connection.execute_batch(sql).unwrap();
        }
        connection.execute_batch(
            "PRAGMA user_version = 2;
             INSERT INTO series (title, normalized_title, cover_key, favorite) VALUES ('Álbum', 'album', 'old-cover', 1);
             INSERT INTO genres (name, normalized_name) VALUES ('Drama', 'drama');
             INSERT INTO series_genres VALUES (1, 1);",
        ).unwrap();
        drop(connection);
        let connection = open(temp.path()).unwrap();
        assert_eq!(schema_version(&connection).unwrap(), 10);
        let catalog = crate::repositories::catalog(&connection).unwrap();
        let series = &catalog.series[0];
        assert_eq!(series.title, "Álbum");
        assert_eq!(series.cover_key.as_deref(), Some("old-cover"));
        assert!(series.favorite);
        assert_eq!(series.genre_ids, [catalog.genres[0].id]);
        assert!(
            crate::repositories::content::list(&connection, series.id)
                .unwrap()
                .categories
                .is_empty()
        );
    }

    #[test]
    fn upgrades_version_one_without_changing_settings() {
        let temporary = tempdir().unwrap();
        let connection = Connection::open(temporary.path().join(DATABASE_NAME)).unwrap();
        connection.execute_batch(MIGRATIONS[0].1).unwrap();
        connection.pragma_update(None, "user_version", 1).unwrap();
        connection
            .execute(
                "INSERT INTO settings VALUES (?1, ?2)",
                ["theme", "\"dark\""],
            )
            .unwrap();
        drop(connection);
        let connection = open(temporary.path()).unwrap();
        assert_eq!(schema_version(&connection).unwrap(), 10);
        let value: String = connection
            .query_row(
                "SELECT value FROM settings WHERE key = ?1",
                ["theme"],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(value, "\"dark\"");
        assert!(connection.prepare("SELECT id FROM series").is_ok());
    }

    #[test]
    fn initializes_and_preserves_data_on_reopen() {
        let temporary = tempdir().unwrap();
        let data_dir = temporary.path().join("app-data");
        let connection = open(&data_dir).unwrap();
        assert_eq!(schema_version(&connection).unwrap(), 10);
        connection
            .execute(
                "INSERT INTO settings (key, value) VALUES (?1, ?2)",
                ["test", r#"{"enabled":true}"#],
            )
            .unwrap();
        drop(connection);

        let reopened = open(&data_dir).unwrap();
        assert_eq!(schema_version(&reopened).unwrap(), 10);
        assert!(
            reopened
                .pragma_query_value(None, "foreign_keys", |row| row.get::<_, bool>(0))
                .unwrap()
        );
        let value: String = reopened
            .query_row(
                "SELECT value FROM settings WHERE key = ?1",
                ["test"],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(value, r#"{"enabled":true}"#);
    }

    #[test]
    fn rejects_invalid_settings_values() {
        let temporary = tempdir().unwrap();
        let connection = open(temporary.path()).unwrap();
        let result = connection.execute(
            "INSERT INTO settings (key, value) VALUES (?1, ?2)",
            ["test", "invalid-json"],
        );
        assert_eq!(
            result.unwrap_err().sqlite_error_code(),
            Some(rusqlite::ErrorCode::ConstraintViolation)
        );
    }

    #[test]
    fn leaves_version_unchanged_when_migration_fails() {
        let temporary = tempdir().unwrap();
        let connection = Connection::open(temporary.path().join(DATABASE_NAME)).unwrap();
        connection
            .execute_batch("CREATE TABLE settings (old_value TEXT);")
            .unwrap();
        drop(connection);

        assert_eq!(open(temporary.path()).unwrap_err(), DatabaseError::Migrate);
        let unchanged = Connection::open(temporary.path().join(DATABASE_NAME)).unwrap();
        assert_eq!(schema_version(&unchanged).unwrap(), 0);
        assert!(unchanged.prepare("SELECT old_value FROM settings").is_ok());
    }

    #[test]
    fn rejects_a_newer_schema_without_downgrading_it() {
        let temporary = tempdir().unwrap();
        let connection = open(temporary.path()).unwrap();
        connection.pragma_update(None, "user_version", 99).unwrap();
        drop(connection);

        assert_eq!(
            open(temporary.path()).unwrap_err(),
            DatabaseError::UnsupportedSchema
        );
        let unchanged = Connection::open(temporary.path().join(DATABASE_NAME)).unwrap();
        assert_eq!(schema_version(&unchanged).unwrap(), 99);
    }

    #[test]
    fn reports_an_unusable_data_directory() {
        let temporary = tempdir().unwrap();
        let file = temporary.path().join("app-data");
        fs::write(&file, "file").unwrap();
        assert_eq!(open(&file).unwrap_err(), DatabaseError::CreateDirectory);
    }
}
