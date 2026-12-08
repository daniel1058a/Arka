use std::path::Path;

use rusqlite::{Error as SqlError, TransactionBehavior};
use serde::{Deserialize, Serialize};
use tauri::Url;

use crate::{
    domain::valid_label,
    repositories::{
        content::{self as content_repo, SeriesContents},
        media_links as repo,
        taxonomy::{self, Group},
    },
};

use super::{
    catalog::{CatalogError, open},
    content::{Placement, existing_cover, finish, move_relative},
    taxonomy::save_term,
};

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum CategorySelection {
    Existing { id: i64 },
    New { name: String },
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum Change {
    Save {
        id: Option<i64>,
        category: CategorySelection,
        name: String,
        url: String,
        #[serde(default)]
        favorite: bool,
        #[serde(default)]
        allow_duplicate: bool,
    },
    Delete {
        id: i64,
    },
    Favorite {
        id: i64,
        favorite: bool,
    },
    Move {
        id: i64,
        target_id: i64,
        placement: Placement,
    },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkLibrary {
    links: Vec<repo::LinkedEntry>,
    categories: Vec<taxonomy::Term>,
    recency: Vec<repo::Recency>,
}

pub fn library(data_dir: &Path) -> Result<LinkLibrary, CatalogError> {
    let mut connection = open(data_dir)?;
    let tx = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    super::preferences::prune_link_filters(&tx)?;
    let result = LinkLibrary {
        links: repo::global(&tx)?,
        categories: taxonomy::list(&tx, Group::MediaLinkCategory)?,
        recency: repo::recency(&tx)?,
    };
    tx.commit()?;
    Ok(result)
}

pub fn reorder(
    data_dir: &Path,
    id: i64,
    target_id: i64,
    placement: Placement,
) -> Result<(), CatalogError> {
    let mut connection = open(data_dir)?;
    let tx = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let mut order = repo::global_order(&tx)?;
    if move_relative(&mut order, id, target_id, placement)
        .map_err(|_| CatalogError::MediaLinkNotFound)?
    {
        repo::write_global_order(&tx, &order)?;
    }
    tx.commit()?;
    Ok(())
}

pub fn change(
    data_dir: &Path,
    series_id: i64,
    content_id: i64,
    change: Change,
) -> Result<SeriesContents, CatalogError> {
    let mut connection = open(data_dir)?;
    let tx = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    existing_cover(&tx, series_id, content_id)?;
    match change {
        Change::Save {
            id,
            category,
            name,
            url,
            favorite,
            allow_duplicate,
        } => {
            let name = name.trim();
            if !valid_label(name, 200) {
                return Err(CatalogError::InvalidMediaLinkName);
            }
            let url = https_url(&url)?;
            if !allow_duplicate && repo::duplicate(&tx, id, url.as_str())? {
                return Err(CatalogError::DuplicateMediaUrl);
            }
            let category_id = match category {
                CategorySelection::Existing { id } => {
                    if !taxonomy::exists(&tx, Group::MediaLinkCategory, id)? {
                        return Err(CatalogError::InvalidMediaCategory);
                    }
                    id
                }
                CategorySelection::New { name } => {
                    save_term(&tx, Group::MediaLinkCategory, None, &name)?
                }
            };
            if !repo::save(
                &tx,
                content_id,
                id,
                repo::Values {
                    category_id,
                    name,
                    url: url.as_str(),
                    favorite,
                },
            )? {
                return Err(CatalogError::MediaLinkNotFound);
            }
        }
        Change::Delete { id } => {
            if !repo::delete(&tx, content_id, id)? {
                return Err(CatalogError::MediaLinkNotFound);
            }
        }
        Change::Favorite { id, favorite } => {
            if !repo::favorite(&tx, content_id, id, favorite)? {
                return Err(CatalogError::MediaLinkNotFound);
            }
            return finish(tx, series_id);
        }
        Change::Move {
            id,
            target_id,
            placement,
        } => {
            let mut order = repo::order(&tx, content_id)?;
            let moved = move_relative(&mut order, id, target_id, placement)
                .map_err(|_| CatalogError::MediaLinkNotFound)?;
            if !moved {
                return finish(tx, series_id);
            }
            repo::write_order(&tx, content_id, &order)?;
        }
    }
    super::preferences::prune_link_filters(&tx)?;
    content_repo::touch(&tx, content_id)?;
    content_repo::touch_series(&tx, series_id)?;
    finish(tx, series_id)
}

fn stored_url(data_dir: &Path, id: i64) -> Result<(String, Url), CatalogError> {
    let value = repo::url(&open(data_dir)?, id).map_err(|error| match error {
        SqlError::QueryReturnedNoRows => CatalogError::MediaLinkNotFound,
        _ => error.into(),
    })?;
    let url = https_url(&value)?;
    Ok((value, url))
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum OpenOutcome {
    Recorded,
    Unchanged,
    HistoryUnavailable,
}

// The caller holds the library gate throughout, including the external handoff.
pub fn open_external(
    data_dir: &Path,
    id: i64,
    launch: impl FnOnce(&Url) -> Result<(), CatalogError>,
) -> Result<OpenOutcome, CatalogError> {
    let (stored, url) = stored_url(data_dir, id)?;
    launch(&url)?;
    let opened_at = chrono::Utc::now().timestamp_millis().max(0);
    let recorded = open(data_dir)
        .and_then(|connection| Ok(repo::record_open(&connection, id, &stored, opened_at)?));
    Ok(match recorded {
        Ok(true) => OpenOutcome::Recorded,
        Ok(false) => OpenOutcome::Unchanged,
        Err(_) => OpenOutcome::HistoryUnavailable,
    })
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum RecencyChange {
    Forget { id: i64 },
    Clear,
}

pub fn recency(
    data_dir: &Path,
    change: Option<RecencyChange>,
) -> Result<Option<Vec<repo::Recency>>, CatalogError> {
    let connection = open(data_dir)?;
    let Some(change) = change else {
        return Ok(Some(repo::recency(&connection)?));
    };
    match change {
        RecencyChange::Forget { id } => repo::forget_recency(&connection, id)?,
        RecencyChange::Clear => repo::clear_recency(&connection)?,
    }
    Ok(None)
}

pub(super) fn https_url(input: &str) -> Result<Url, CatalogError> {
    let input = input.trim();
    let invalid = CatalogError::InvalidMediaUrl;
    let Some((scheme, remainder)) = input.split_once("://") else {
        return Err(invalid);
    };
    let authority = remainder.split(['/', '?', '#']).next().unwrap_or_default();
    if !scheme.eq_ignore_ascii_case("https")
        || authority.is_empty()
        || authority.contains('@')
        || input.len() > 4096
        || input.contains(|ch: char| ch.is_control() || ch.is_whitespace() || ch == '\\')
        || input.match_indices('%').any(|(position, _)| {
            !input
                .as_bytes()
                .get(position + 1..position + 3)
                .is_some_and(|pair| pair.iter().all(u8::is_ascii_hexdigit))
        })
    {
        return Err(invalid);
    }
    let url = Url::parse(input).map_err(|_| CatalogError::InvalidMediaUrl)?;
    if url.scheme() != "https" || !url.has_host() || url.as_str().len() > 4096 {
        return Err(invalid);
    }
    Ok(url)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::taxonomy::{self, Change as TermChange};
    use tempfile::tempdir;

    fn seed(root: &Path) {
        open(root).unwrap().execute_batch(
            "INSERT INTO series (title, normalized_title) VALUES ('Serie', 'serie'), ('Otra', 'otra');
             INSERT INTO categories (name, normalized_name) VALUES ('Temporada', 'temporada');
             INSERT INTO contents (series_id, category_id, title, sort_order)
             VALUES (1,1,'Piloto',0), (1,1,'Final',1), (2,1,'Especial',0);",
        ).unwrap();
    }

    fn save(
        root: &Path,
        content_id: i64,
        id: Option<i64>,
        category: CategorySelection,
        name: &str,
        url: &str,
    ) -> Result<SeriesContents, CatalogError> {
        change(
            root,
            1,
            content_id,
            Change::Save {
                id,
                category,
                name: name.into(),
                url: url.into(),
                favorite: false,
                allow_duplicate: false,
            },
        )
    }

    fn new_category(name: &str) -> CategorySelection {
        CategorySelection::New { name: name.into() }
    }

    #[test]
    fn projects_a_large_library_without_reordering_or_rewriting_the_database() {
        let temp = tempdir().unwrap();
        let root = temp.path();
        let connection = open(root).unwrap();
        connection.execute_batch(
            "BEGIN;
             INSERT INTO categories VALUES (1,'Temporada','temporada'),(2,'Película','pelicula'),(3,'Especial','especial');
             INSERT INTO media_link_categories VALUES (1,'OP','op'),(2,'Vídeo','video'),(3,'Tráiler','trailer'),(4,'Otros','otros');
             WITH RECURSIVE numbers(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM numbers WHERE i<124)
             INSERT INTO series(id,title,normalized_title,cover_key)
             SELECT i,'Serie '||((i+1)/2),'serie '||((i+1)/2),CASE WHEN i%2=1 THEN printf('series-%d',i) END FROM numbers;
             WITH slot(j) AS (VALUES(0),(1),(2))
             INSERT INTO contents(id,series_id,category_id,title,sort_order,cover_key)
             SELECT (s.id-1)*3+j+1,s.id,j+1,'Contenido',CASE j WHEN 1 THEN 0 ELSE 7 END,
                    CASE WHEN j=0 THEN printf('content-%d',s.id) END FROM series s CROSS JOIN slot;
             WITH RECURSIVE numbers(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM numbers WHERE i<499)
             INSERT INTO media_links(id,content_id,category_id,name,url,favorite,sort_order,global_order)
             SELECT i+1,(i%120)*3+(i/120)%3+1,(i%4)+1,'Enlace '||i,
                    'https://example.com/'||(i%499),i%7=0,7-i/120,499-i FROM numbers;
             INSERT INTO media_link_recency
             SELECT id,1700000000000 + id/2 FROM media_links WHERE id BETWEEN 1 AND 35 OR id=500;
             COMMIT;",
        ).unwrap();
        let path = root.join("database.sqlite3");
        let before = std::fs::read(&path).unwrap();
        let data = library(root).unwrap();
        assert_eq!(data.links.len(), 500);
        assert_eq!(data.categories.len(), 4);
        assert_eq!(data.recency.len(), 36);
        assert_eq!(data.recency[0].id, 500);
        assert_eq!((data.recency[1].id, data.recency[2].id), (34, 35));
        let series: std::collections::HashSet<_> =
            data.links.iter().map(|entry| entry.series_id).collect();
        assert_eq!(series.len(), 120);
        let series_one: Vec<_> = data
            .links
            .iter()
            .filter(|entry| entry.series_id == 1)
            .collect();
        assert_eq!(
            series_one
                .iter()
                .map(|entry| entry.link.id)
                .collect::<Vec<_>>(),
            [481, 361, 241, 121, 1]
        );
        assert_eq!(series_one[0].content_id, 2);
        assert_eq!(series_one[0].content_order, 0);
        assert_eq!(series_one[0].content_category_name, "Película");
        assert!(series_one[0].content_cover_key.is_none());
        assert_eq!(series_one[0].series_cover_key.as_deref(), Some("series-1"));
        assert_eq!(series_one[1].link_order, 4);
        assert_eq!(
            series_one[1].content_cover_key.as_deref(),
            Some("content-1")
        );
        assert_ne!(data.links[0].link.id, data.links[499].link.id);
        assert_eq!(data.links[0].link.url, data.links[499].link.url);
        assert_eq!(data.links[0].series_title, data.links[1].series_title);
        assert_eq!(std::fs::read(path).unwrap(), before);
        assert_eq!(
            crate::infrastructure::database::schema_version(&connection).unwrap(),
            10
        );
        let integrity: String = connection
            .query_row("PRAGMA integrity_check", [], |row| row.get(0))
            .unwrap();
        assert_eq!(integrity, "ok");
        assert!(
            !connection
                .prepare("PRAGMA foreign_key_check")
                .unwrap()
                .exists([])
                .unwrap()
        );
        assert_eq!(
            connection
                .query_row("SELECT COUNT(*) FROM contents", [], |row| row
                    .get::<_, i64>(0))
                .unwrap(),
            372
        );
    }

    #[test]
    fn records_only_accepted_requests_and_reports_history_failure_without_reopening() {
        let temp = tempdir().unwrap();
        let root = temp.path();
        seed(root);
        let db = open(root).unwrap();
        db.execute_batch(
            "INSERT INTO media_link_categories VALUES (1,'OP','op');
             INSERT INTO media_links (id,content_id,category_id,name,url,sort_order)
             VALUES (10,1,1,'Uno','https://example.com/a',0),
                    (11,2,1,'Dos','https://example.com/a',0),
                    (12,3,1,'Inválido','https://',0);",
        )
        .unwrap();
        assert_eq!(
            open_external(root, 99, |_| panic!("missing link reached opener")),
            Err(CatalogError::MediaLinkNotFound)
        );
        assert_eq!(
            open_external(root, 12, |_| panic!("invalid URL reached opener")),
            Err(CatalogError::InvalidMediaUrl)
        );
        assert_eq!(
            open_external(root, 10, |_| Err(CatalogError::MediaLinkOpenFailed)),
            Err(CatalogError::MediaLinkOpenFailed)
        );
        assert!(repo::recency(&db).unwrap().is_empty());
        let launched = std::cell::Cell::new(0);
        assert_eq!(
            open_external(root, 10, |url| {
                assert_eq!(url.as_str(), "https://example.com/a");
                launched.set(launched.get() + 1);
                Ok(())
            }),
            Ok(OpenOutcome::Recorded)
        );
        let first = repo::recency(&db).unwrap()[0].opened_at;
        open_external(root, 10, |_| Ok(())).unwrap();
        assert_eq!(
            open_external(root, 11, |_| Ok(())),
            Ok(OpenOutcome::Recorded)
        );
        let rows = repo::recency(&open(root).unwrap()).unwrap();
        assert_eq!(rows.len(), 2);
        assert!(rows.iter().find(|row| row.id == 10).unwrap().opened_at >= first);
        assert_eq!(
            recency(root, Some(RecencyChange::Forget { id: 10 })).unwrap(),
            None
        );
        assert!(repo::url(&db, 10).is_ok());
        assert_eq!(
            open_external(root, 10, |_| Ok(())),
            Ok(OpenOutcome::Recorded)
        );
        assert_eq!(recency(root, Some(RecencyChange::Clear)).unwrap(), None);
        assert!(repo::recency(&db).unwrap().is_empty());
        assert_eq!(repo::global(&db).unwrap().len(), 3);

        assert_eq!(
            open_external(root, 10, |_| {
                launched.set(launched.get() + 1);
                db.execute_batch(
                    "CREATE TRIGGER test_fail_recency BEFORE INSERT ON media_link_recency
                 BEGIN SELECT RAISE(ABORT,'test write failure'); END;",
                )
                .unwrap();
                Ok(())
            }),
            Ok(OpenOutcome::HistoryUnavailable)
        );
        assert_eq!(launched.get(), 2);
        assert!(repo::recency(&db).unwrap().is_empty());
    }

    #[test]
    fn retains_the_newest_concurrent_timestamp_and_skips_removed_or_changed_links() {
        let temp = tempdir().unwrap();
        let root = temp.path();
        seed(root);
        let db = open(root).unwrap();
        db.execute_batch(
            "INSERT INTO media_link_categories VALUES (1,'OP','op');
             INSERT INTO media_links (id,content_id,category_id,name,url,sort_order)
             VALUES (10,1,1,'Uno','https://example.com/a',0),(11,2,1,'Dos','https://example.com/a',0);",
        ).unwrap();
        let barrier = std::sync::Barrier::new(3);
        std::thread::scope(|scope| {
            for timestamp in [300, 100] {
                let barrier = &barrier;
                scope.spawn(move || {
                    let connection = open(root).unwrap();
                    barrier.wait();
                    repo::record_open(&connection, 10, "https://example.com/a", timestamp).unwrap();
                });
            }
            barrier.wait();
        });
        assert!(!repo::record_open(&db, 10, "https://example.com/a", 200).unwrap());
        assert_eq!(
            repo::recency(&db).unwrap(),
            vec![repo::Recency {
                id: 10,
                opened_at: 300
            }]
        );
        assert_eq!(
            open_external(root, 10, |_| {
                db.execute(
                    "UPDATE media_links SET url='https://example.com/new' WHERE id=10",
                    [],
                )
                .unwrap();
                Ok(())
            }),
            Ok(OpenOutcome::Unchanged)
        );
        assert_eq!(
            open_external(root, 11, |_| {
                db.execute("DELETE FROM media_links WHERE id=11", [])
                    .unwrap();
                Ok(())
            }),
            Ok(OpenOutcome::Unchanged)
        );
        assert!(repo::recency(&db).unwrap().is_empty());
    }

    #[test]
    fn resets_history_only_for_effective_url_changes_and_cascades_deletions() {
        let temp = tempdir().unwrap();
        let root = temp.path();
        seed(root);
        let db = open(root).unwrap();
        db.execute_batch(
            "INSERT INTO media_link_categories VALUES (1,'OP','op'),(2,'Tráiler','trailer');
             INSERT INTO media_links (id,content_id,category_id,name,url,sort_order)
             VALUES (10,1,1,'Uno','https://example.com/a',0),
                    (11,1,1,'Borrar enlace','https://example.com/b',1),
                    (12,2,1,'Borrar contenido','https://example.com/c',0),
                    (13,3,1,'Borrar serie','https://example.com/d',0);
             INSERT INTO media_link_recency SELECT id,1000 FROM media_links;",
        )
        .unwrap();
        save(
            root,
            1,
            Some(10),
            CategorySelection::Existing { id: 2 },
            "Nuevo título",
            " HTTPS://EXAMPLE.COM/a ",
        )
        .unwrap();
        change(
            root,
            1,
            1,
            Change::Favorite {
                id: 10,
                favorite: true,
            },
        )
        .unwrap();
        reorder(root, 11, 10, Placement::Before).unwrap();
        assert_eq!(repo::recency(&db).unwrap().len(), 4);
        save(
            root,
            1,
            Some(10),
            CategorySelection::Existing { id: 2 },
            "Nuevo título",
            "https://example.com/otro",
        )
        .unwrap();
        assert_eq!(repo::url(&db, 10).unwrap(), "https://example.com/otro");
        assert_eq!(
            repo::recency(&db)
                .unwrap()
                .iter()
                .map(|row| row.id)
                .collect::<Vec<_>>(),
            [11, 12, 13]
        );
        change(root, 1, 1, Change::Delete { id: 11 }).unwrap();
        assert_eq!(repo::recency(&db).unwrap().len(), 2);
        db.execute("DELETE FROM contents WHERE id=2", []).unwrap();
        assert_eq!(repo::recency(&db).unwrap().len(), 1);
        db.execute("DELETE FROM series WHERE id=2", []).unwrap();
        assert!(repo::recency(&db).unwrap().is_empty());
        assert!(
            !db.prepare("PRAGMA foreign_key_check")
                .unwrap()
                .exists([])
                .unwrap()
        );
    }

    #[test]
    fn shares_favorites_warns_on_duplicates_and_persists_an_independent_global_order() {
        let temp = tempdir().unwrap();
        let root = temp.path();
        seed(root);
        let original = "https://example.com/same";
        let first = save(root, 1, None, new_category("OP"), "Uno", original).unwrap();
        let id = first.items[0].media_links[0].id;
        let category = first.items[0].media_links[0].category_id;
        save(
            root,
            1,
            Some(id),
            CategorySelection::Existing { id: category },
            "Uno",
            original,
        )
        .unwrap();
        assert_eq!(
            save(root, 2, None, new_category("Sin guardar"), "Dos", original).unwrap_err(),
            CatalogError::DuplicateMediaUrl
        );
        assert_eq!(library(root).unwrap().categories.len(), 1);
        let result = change(
            root,
            1,
            2,
            Change::Save {
                id: None,
                category: new_category("END"),
                name: "Dos".into(),
                url: original.into(),
                favorite: true,
                allow_duplicate: true,
            },
        )
        .unwrap();
        let second = result.items[1].media_links[0].id;
        let second_category = result.items[1].media_links[0].category_id;
        change(root, 1, 1, Change::Favorite { id, favorite: true }).unwrap();
        reorder(root, second, id, Placement::Before).unwrap();
        let rows = library(root).unwrap().links;
        assert_eq!(
            rows.iter().map(|row| row.link.id).collect::<Vec<_>>(),
            [second, id]
        );
        assert!(
            rows.iter().all(|row| row.link.favorite
                && row.created_at.is_some()
                && row.updated_at.is_some())
        );
        let next = save(
            root,
            1,
            None,
            CategorySelection::Existing { id: category },
            "Tres",
            "https://example.com/tres",
        )
        .unwrap();
        let third = next.items[0].media_links[1].id;
        assert_eq!(
            repo::global_order(&open(root).unwrap()).unwrap(),
            [second, id, third]
        );
        assert_eq!(next.items[0].media_links[0].id, id);
        let input = serde_json::from_value(
            serde_json::json!({"links":{"categoryIds":[second_category],"favoriteOnly":true}}),
        )
        .unwrap();
        super::super::preferences::access(root, Some(input)).unwrap();
        change(root, 1, 2, Change::Delete { id: second }).unwrap();
        let connection = open(root).unwrap();
        let kept: String = connection.query_row(
            "SELECT json_extract(value, '$.links.categoryIds') FROM settings WHERE key='catalog.preferences.v1'",
            [], |row| row.get(0),
        ).unwrap();
        assert_eq!(kept, "[]");
        assert_eq!(repo::global_order(&connection).unwrap(), [id, third]);
    }

    #[test]
    fn stores_multiple_platforms_and_preserves_link_ids_order_and_categories_on_reopen() {
        let temp = tempdir().unwrap();
        let root = temp.path();
        seed(root);
        let first = save(
            root,
            1,
            None,
            new_category(" OP "),
            "Apertura",
            "https://www.youtube.com/watch?v=demo",
        )
        .unwrap();
        let op = first.items[0].media_links[0].category_id;
        let first_link = first.items[0].media_links[0].id;
        let series = save(
            root,
            1,
            None,
            new_category("Tráiler"),
            "Avance",
            "https://vimeo.com/123",
        )
        .unwrap();
        let second_link = series.items[0].media_links[1].id;
        assert_eq!(series.items[0].media_links[1].category_name, "Tráiler");
        let another = save(
            root,
            2,
            None,
            CategorySelection::Existing { id: op },
            "Final",
            "https://example.com/final",
        )
        .unwrap();
        assert_eq!(
            another
                .media_link_categories
                .iter()
                .find(|term| term.id == op)
                .unwrap()
                .usage,
            2
        );
        let third_link = another.items[1].media_links[0].id;
        assert_eq!(
            change(
                root,
                1,
                1,
                Change::Move {
                    id: first_link,
                    target_id: third_link,
                    placement: Placement::After,
                }
            )
            .unwrap_err(),
            CatalogError::MediaLinkNotFound
        );
        assert_eq!(
            change(root, 1, 1, Change::Delete { id: third_link }).unwrap_err(),
            CatalogError::MediaLinkNotFound
        );
        assert_eq!(
            change(root, 1, 3, Change::Delete { id: first_link }).unwrap_err(),
            CatalogError::ContentNotFound
        );
        change(
            root,
            1,
            1,
            Change::Move {
                id: first_link,
                target_id: second_link,
                placement: Placement::After,
            },
        )
        .unwrap();
        save(
            root,
            1,
            Some(first_link),
            CategorySelection::Existing { id: op },
            "Editada",
            "HTTPS://example.org/opening",
        )
        .unwrap();

        let reopened = super::super::content::list(root, 1).unwrap();
        assert_eq!(
            reopened.items[0]
                .media_links
                .iter()
                .map(|link| link.id)
                .collect::<Vec<_>>(),
            [second_link, first_link]
        );
        assert_eq!(reopened.items[0].media_links[1].name, "Editada");
        assert_eq!(
            stored_url(root, first_link).unwrap().1.as_str(),
            "https://example.org/opening"
        );
        assert_eq!(reopened.items[1].media_links[0].category_id, op);
        change(root, 1, 1, Change::Delete { id: first_link }).unwrap();
        super::super::content::delete(root, 1, 1).unwrap();
        assert_eq!(
            stored_url(root, second_link),
            Err(CatalogError::MediaLinkNotFound)
        );
        let remaining = taxonomy::access(root, None).unwrap();
        assert_eq!(remaining.media_link_categories.len(), 2);
        assert_eq!(
            remaining
                .media_link_categories
                .iter()
                .find(|term| term.id == op)
                .unwrap()
                .usage,
            1
        );
        assert!(
            !open(root)
                .unwrap()
                .prepare("PRAGMA foreign_key_check")
                .unwrap()
                .exists([])
                .unwrap()
        );
    }

    #[test]
    fn renames_and_reassigns_atomically_without_cascading_links() {
        let temp = tempdir().unwrap();
        let root = temp.path();
        seed(root);
        let first = save(
            root,
            1,
            None,
            new_category("OP"),
            "Tema",
            "https://example.com/1",
        )
        .unwrap();
        let id = first.items[0].media_links[0].id;
        let op = first.items[0].media_links[0].category_id;
        save(
            root,
            2,
            None,
            CategorySelection::Existing { id: op },
            "Tema alternativo",
            "https://example.com/2",
        )
        .unwrap();
        let group = Group::MediaLinkCategory;
        let upsert = |id, name: &str| {
            taxonomy::access(
                root,
                Some(TermChange::Save {
                    group,
                    id,
                    name: name.into(),
                }),
            )
        };
        assert_eq!(
            upsert(None, "  op ").unwrap_err(),
            CatalogError::DuplicateTerm
        );
        assert_eq!(
            upsert(None, " \t ").unwrap_err(),
            CatalogError::InvalidMediaCategory
        );
        let renamed = upsert(Some(op), "Introducción").unwrap();
        assert_eq!(renamed.media_link_categories[0].usage, 2);
        let destination = upsert(None, "Música")
            .unwrap()
            .media_link_categories
            .into_iter()
            .find(|term| term.id != op)
            .unwrap()
            .id;
        let series = super::super::content::list(root, 1).unwrap();
        assert!(
            series
                .items
                .iter()
                .all(|item| item.media_links[0].category_name == "Introducción")
        );
        let delete = |replacement_id| {
            taxonomy::access(
                root,
                Some(TermChange::Delete {
                    group,
                    id: op,
                    replacement_id,
                }),
            )
        };
        assert_eq!(delete(None).unwrap_err(), CatalogError::CategoryInUse);
        assert_eq!(
            delete(Some(op)).unwrap_err(),
            CatalogError::InvalidReplacementCategory
        );
        assert_eq!(
            delete(Some(999)).unwrap_err(),
            CatalogError::InvalidReplacementCategory
        );
        let connection = open(root).unwrap();
        assert!(
            connection
                .execute("DELETE FROM media_link_categories WHERE id = ?1", [op])
                .is_err()
        );
        connection
            .execute_batch(
                "CREATE TRIGGER test_failure BEFORE DELETE ON media_link_categories
             BEGIN SELECT RAISE(ABORT, 'test'); END;",
            )
            .unwrap();
        assert_eq!(
            delete(Some(destination)).unwrap_err(),
            CatalogError::CatalogUnavailable
        );
        let series = super::super::content::list(root, 1).unwrap();
        assert!(
            series
                .items
                .iter()
                .all(|item| item.media_links[0].category_id == op)
        );
        connection
            .execute_batch("DROP TRIGGER test_failure")
            .unwrap();
        let result = delete(Some(destination)).unwrap();
        assert_eq!(result.media_link_categories[0].usage, 2);
        let series = super::super::content::list(root, 1).unwrap();
        assert_eq!(series.items[0].media_links[0].id, id);
        assert!(
            series
                .items
                .iter()
                .all(|item| item.media_links[0].category_id == destination)
        );
        assert_eq!(series.items[0].category_id, 1);
    }

    #[test]
    fn rejects_bad_urls_and_never_creates_a_category_on_failed_link_save() {
        let temp = tempdir().unwrap();
        let root = temp.path();
        seed(root);
        for input in [
            "",
            "http://example.com",
            "javascript:alert(1)",
            "file:///C:/file",
            "data:text/plain,a",
            "https:///example.com",
            "https:example.com",
            "https://",
            "https://example.com:99999/",
            "https://user:secret@example.com",
            "https://exa mple.com",
            "https://example.com/a\nb",
            "https://example.com/\\path",
            "https://example.com/%xx",
        ] {
            assert_eq!(
                save(root, 1, None, new_category("Temporal"), "Tema", input).unwrap_err(),
                CatalogError::InvalidMediaUrl,
                "{input:?}"
            );
        }
        assert_eq!(
            save(
                root,
                1,
                None,
                new_category("Temporal"),
                " ",
                "https://example.com"
            )
            .unwrap_err(),
            CatalogError::InvalidMediaLinkName
        );
        assert_eq!(
            save(
                root,
                1,
                None,
                CategorySelection::Existing { id: 1 },
                "Tema",
                "https://example.com"
            )
            .unwrap_err(),
            CatalogError::InvalidMediaCategory
        );
        assert!(
            taxonomy::access(root, None)
                .unwrap()
                .media_link_categories
                .is_empty()
        );

        let series = save(
            root,
            1,
            None,
            new_category("OP"),
            "Tema",
            " https://example.com/%20?x=1#cap ",
        )
        .unwrap();
        let id = series.items[0].media_links[0].id;
        open(root)
            .unwrap()
            .execute(
                "UPDATE media_links SET url = 'https://' WHERE id = ?1",
                [id],
            )
            .unwrap();
        assert_eq!(stored_url(root, id), Err(CatalogError::InvalidMediaUrl));
    }
}
