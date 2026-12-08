use std::collections::BTreeMap;

use rusqlite::{Connection, Result, params, params_from_iter};
use serde::Serialize;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaLink {
    pub id: i64,
    pub category_id: i64,
    pub category_name: String,
    pub name: String,
    pub url: String,
    pub favorite: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkedEntry {
    #[serde(flatten)]
    pub link: MediaLink,
    pub series_id: i64,
    pub series_title: String,
    pub series_cover_key: Option<String>,
    pub content_id: i64,
    pub content_title: String,
    pub content_cover_key: Option<String>,
    pub global_order: i64,
    pub created_at: Option<String>,
    pub updated_at: Option<String>,
    pub content_category_name: String,
    pub content_order: i64,
    pub link_order: i64,
}

fn read_link(row: &rusqlite::Row<'_>, start: usize) -> Result<MediaLink> {
    Ok(MediaLink {
        id: row.get(start)?,
        category_id: row.get(start + 1)?,
        category_name: row.get(start + 2)?,
        name: row.get(start + 3)?,
        url: row.get(start + 4)?,
        favorite: row.get(start + 5)?,
    })
}

pub fn global(connection: &Connection) -> Result<Vec<LinkedEntry>> {
    connection
        .prepare(
            "SELECT l.id, a.id, a.name, l.name, l.url, l.favorite, s.id, s.title, s.cover_key,
         c.id, c.title, c.cover_key, l.global_order, l.created_at, l.updated_at,
         ca.name, c.sort_order, l.sort_order
         FROM media_links l JOIN media_link_categories a ON a.id = l.category_id
         JOIN contents c ON c.id = l.content_id JOIN series s ON s.id = c.series_id
         JOIN categories ca ON ca.id = c.category_id
         ORDER BY l.global_order, l.id",
        )?
        .query_map([], |row| {
            Ok(LinkedEntry {
                link: read_link(row, 0)?,
                series_id: row.get(6)?,
                series_title: row.get(7)?,
                series_cover_key: row.get(8)?,
                content_id: row.get(9)?,
                content_title: row.get(10)?,
                content_cover_key: row.get(11)?,
                global_order: row.get(12)?,
                created_at: row.get(13)?,
                updated_at: row.get(14)?,
                content_category_name: row.get(15)?,
                content_order: row.get(16)?,
                link_order: row.get(17)?,
            })
        })?
        .collect()
}

pub fn duplicate(connection: &Connection, id: Option<i64>, url: &str) -> Result<bool> {
    connection
        .prepare("SELECT 1 FROM media_links WHERE url = ?1 AND id IS NOT ?2 LIMIT 1")?
        .exists(params![url, id])
}

pub fn favorite(connection: &Connection, content_id: i64, id: i64, value: bool) -> Result<bool> {
    connection.execute(
        "UPDATE media_links SET favorite = ?1,
         updated_at = CASE WHEN favorite <> ?1 THEN strftime('%Y-%m-%dT%H:%M:%fZ', 'now') ELSE updated_at END
         WHERE content_id = ?2 AND id = ?3", params![value, content_id, id],
    ).map(|changed| changed == 1)
}

pub fn global_order(connection: &Connection) -> Result<Vec<i64>> {
    connection
        .prepare("SELECT id FROM media_links ORDER BY global_order, id")?
        .query_map([], |row| row.get(0))?
        .collect()
}

pub fn write_global_order(connection: &Connection, ids: &[i64]) -> Result<()> {
    let mut update = connection
        .prepare("UPDATE media_links SET global_order = ?1 WHERE id = ?2 AND global_order <> ?1")?;
    for (position, id) in (0_i64..).zip(ids) {
        update.execute(params![position, id])?;
    }
    Ok(())
}

pub enum Scope {
    Series(i64),
    Watching,
}

pub fn grouped(connection: &Connection, scope: Scope) -> Result<BTreeMap<i64, Vec<MediaLink>>> {
    let (filter, series_id) = match scope {
        Scope::Series(id) => ("c.series_id = ?1", Some(id)),
        Scope::Watching => (
            "EXISTS (SELECT 1 FROM watch_sessions w
             WHERE w.content_id = c.id AND w.status = 'watching')",
            None,
        ),
    };
    let mut query = connection.prepare(&format!(
        "SELECT l.content_id, l.id, a.id, a.name, l.name, l.url, l.favorite
         FROM contents c JOIN media_links l ON l.content_id = c.id
         JOIN media_link_categories a ON a.id = l.category_id
         WHERE {filter} ORDER BY l.content_id, l.sort_order, l.id"
    ))?;
    let rows = query.query_map(params_from_iter(series_id), |row| {
        Ok((row.get(0)?, read_link(row, 1)?))
    })?;
    let mut links = BTreeMap::<_, Vec<_>>::new();
    for row in rows {
        let (content_id, link) = row?;
        links.entry(content_id).or_default().push(link);
    }
    Ok(links)
}

pub struct Values<'a> {
    pub category_id: i64,
    pub name: &'a str,
    pub url: &'a str,
    pub favorite: bool,
}

pub fn save(
    connection: &Connection,
    content_id: i64,
    id: Option<i64>,
    values: Values<'_>,
) -> Result<bool> {
    let Values {
        category_id,
        name,
        url,
        favorite,
    } = values;
    let changed = if let Some(id) = id {
        connection.execute(
            "UPDATE media_links SET category_id = ?1, name = ?2, url = ?3, favorite = ?5,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE content_id = ?4 AND id = ?6",
            params![category_id, name, url, content_id, favorite, id],
        )?
    } else {
        connection.execute(
            "INSERT INTO media_links (category_id, name, url, content_id, favorite, sort_order, global_order, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5,
             (SELECT COALESCE(MAX(sort_order) + 1, 0) FROM media_links WHERE content_id = ?4),
             (SELECT COALESCE(MAX(global_order) + 1, 0) FROM media_links),
             strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
            params![category_id, name, url, content_id, favorite],
        )?
    };
    Ok(changed == 1)
}

pub fn delete(connection: &Connection, content_id: i64, id: i64) -> Result<bool> {
    connection
        .execute(
            "DELETE FROM media_links WHERE content_id = ?1 AND id = ?2",
            [content_id, id],
        )
        .map(|changed| changed == 1)
}

pub fn order(connection: &Connection, content_id: i64) -> Result<Vec<i64>> {
    connection
        .prepare("SELECT id FROM media_links WHERE content_id = ?1 ORDER BY sort_order, id")?
        .query_map([content_id], |row| row.get(0))?
        .collect()
}

pub fn write_order(connection: &Connection, content_id: i64, ids: &[i64]) -> Result<()> {
    let mut update = connection.prepare(
        "UPDATE media_links SET sort_order = ?1
         WHERE content_id = ?2 AND id = ?3 AND sort_order <> ?1",
    )?;
    for (position, id) in (0_i64..).zip(ids) {
        update.execute(params![position, content_id, id])?;
    }
    Ok(())
}

pub fn url(connection: &Connection, id: i64) -> Result<String> {
    connection.query_row("SELECT url FROM media_links WHERE id = ?1", [id], |row| {
        row.get(0)
    })
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Recency {
    pub id: i64,
    pub opened_at: i64,
}

pub fn recency(connection: &Connection) -> Result<Vec<Recency>> {
    connection
        .prepare(
            "SELECT media_link_id, last_opened_at_ms FROM media_link_recency
             ORDER BY last_opened_at_ms DESC, media_link_id",
        )?
        .query_map([], |row| {
            Ok(Recency {
                id: row.get(0)?,
                opened_at: row.get(1)?,
            })
        })?
        .collect()
}

pub fn record_open(
    connection: &Connection,
    id: i64,
    stored_url: &str,
    opened_at: i64,
) -> Result<bool> {
    connection
        .execute(
            "INSERT INTO media_link_recency (media_link_id, last_opened_at_ms)
         SELECT id, ?3 FROM media_links WHERE id = ?1 AND url = ?2
         ON CONFLICT (media_link_id) DO UPDATE SET last_opened_at_ms = excluded.last_opened_at_ms
         WHERE excluded.last_opened_at_ms > media_link_recency.last_opened_at_ms",
            params![id, stored_url, opened_at],
        )
        .map(|changed| changed != 0)
}

pub fn forget_recency(connection: &Connection, id: i64) -> Result<()> {
    connection.execute(
        "DELETE FROM media_link_recency WHERE media_link_id = ?1",
        [id],
    )?;
    Ok(())
}

pub fn clear_recency(connection: &Connection) -> Result<()> {
    connection.execute("DELETE FROM media_link_recency", [])?;
    Ok(())
}
