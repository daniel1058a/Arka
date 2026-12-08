use std::{collections::BTreeMap, path::Path};

use rusqlite::{Error as SqlError, TransactionBehavior};
use serde::Deserialize;

use crate::{
    domain::{normalize, valid_label},
    infrastructure::{
        covers::{self, CoverChange, CoverError},
        database,
    },
    repositories::{self as repo, BannerFrame, Catalog, SeriesValues},
};

#[derive(Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CatalogError {
    CatalogUnavailable,
    InvalidTitle,
    InvalidGenre,
    TooManyGenres,
    DuplicateTitle,
    SeriesNotFound,
    InvalidCover,
    CoverTooLarge,
    CoverUnavailable,
    InvalidCategory,
    InvalidYear,
    TextTooLong,
    InvalidSeriesDescription,
    ContentNotFound,
    InvalidContentOrder,
    InvalidProgress,
    InvalidRating,
    InvalidWatchDates,
    ProgressResetRequired,
    DuplicateMediaUrl,
    WatchSessionChanged,
    InvalidPreferences,
    DuplicateTerm,
    TermNotFound,
    CategoryInUse,
    InvalidReplacementCategory,
    InvalidMediaCategory,
    InvalidMediaLinkName,
    InvalidMediaUrl,
    MediaLinkNotFound,
    MediaLinkOpenFailed,
    InvalidBannerPosition,
}

impl From<SqlError> for CatalogError {
    fn from(error: SqlError) -> Self {
        match error {
            SqlError::QueryReturnedNoRows => Self::SeriesNotFound,
            _ => Self::CatalogUnavailable,
        }
    }
}

impl From<CoverError> for CatalogError {
    fn from(error: CoverError) -> Self {
        match error {
            CoverError::Invalid => Self::InvalidCover,
            CoverError::TooLarge => Self::CoverTooLarge,
            CoverError::Unavailable => Self::CoverUnavailable,
        }
    }
}

type Result<T> = std::result::Result<T, CatalogError>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveSeries {
    pub id: Option<i64>,
    pub title: String,
    pub genres: Vec<String>,
    pub description: String,
    pub cover: CoverChange,
    pub panorama: CoverChange,
    pub banner: Option<BannerDraft>,
    pub allow_duplicate: bool,
}

#[derive(Deserialize)]
pub struct BannerDraft {
    pub image: CoverChange,
    pub x: i32,
    pub y: i32,
}

pub(super) fn open(data_dir: &Path) -> Result<rusqlite::Connection> {
    database::open(data_dir).map_err(|_| CatalogError::CatalogUnavailable)
}

pub fn list(data_dir: &Path) -> Result<Catalog> {
    let mut connection = open(data_dir)?;
    let transaction = connection.transaction()?;
    let catalog = repo::catalog(&transaction)?;
    transaction.commit()?;
    Ok(catalog)
}

pub fn save(data_dir: &Path, input: SaveSeries) -> Result<Catalog> {
    let title = input.title.trim();
    if !valid_label(title, 200) {
        return Err(CatalogError::InvalidTitle);
    }
    if input.description.chars().count() > 10_000 || input.description.contains('\0') {
        return Err(CatalogError::InvalidSeriesDescription);
    }
    if input.genres.len() > 50 {
        return Err(CatalogError::TooManyGenres);
    }
    let mut genres = BTreeMap::new();
    for name in &input.genres {
        let name = name.trim();
        if !valid_label(name, 60) {
            return Err(CatalogError::InvalidGenre);
        }
        genres
            .entry(normalize(name))
            .or_insert_with(|| name.to_owned());
    }
    let normalized = normalize(title);
    let cover = input.cover.prepare()?;
    let panorama = input.panorama.prepare()?;
    let (banner, position) = if let Some(draft) = input.banner {
        if !(0..=100).contains(&draft.x) || !(0..=100).contains(&draft.y) {
            return Err(CatalogError::InvalidBannerPosition);
        }
        (draft.image.prepare_banner()?, Some((draft.x, draft.y)))
    } else {
        (CoverChange::Keep.prepare_banner()?, None)
    };

    let mut connection = open(data_dir)?;
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let previous = input
        .id
        .map(|id| repo::series_keys(&transaction, id))
        .transpose()?;
    if !input.allow_duplicate
        && previous
            .as_ref()
            .is_none_or(|keys| keys.normalized_title != normalized)
        && repo::duplicate(&transaction, &normalized, input.id)?
    {
        return Err(CatalogError::DuplicateTitle);
    }
    let old_cover = previous.as_ref().and_then(|keys| keys.cover.as_deref());
    let old_panorama = previous.as_ref().and_then(|keys| keys.panorama.as_deref());
    let old_banner = previous.as_ref().and_then(|keys| keys.banner.as_ref());
    let frame = banner
        .dimensions()
        .or_else(|| old_banner.map(|saved| (saved.frame.width, saved.frame.height)))
        .map(|(width, height)| {
            let (x, y) = position
                .or_else(|| old_banner.map(|saved| (saved.frame.x, saved.frame.y)))
                .unwrap_or((50, 50));
            BannerFrame {
                x,
                y,
                width,
                height,
            }
        });
    cover.persist(data_dir, old_cover, |cover| {
        panorama.persist(data_dir, old_panorama, |panorama| {
            banner.persist(
                data_dir,
                old_banner.map(|saved| saved.key.as_str()),
                |key| {
                    let id = repo::save_series(
                        &transaction,
                        input.id,
                        SeriesValues {
                            title,
                            normalized: &normalized,
                            description: input.description.trim(),
                            cover,
                            panorama,
                            banner: key.zip(frame),
                        },
                    )?;
                    repo::set_genres(&transaction, id, &genres)?;
                    let catalog = repo::catalog(&transaction)?;
                    transaction.commit()?;
                    Ok(catalog)
                },
            )
        })
    })
}

pub fn favorite(data_dir: &Path, id: i64, favorite: bool) -> Result<Catalog> {
    let mut connection = open(data_dir)?;
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if repo::set_favorite(&transaction, id, favorite)? == 0 {
        return Err(CatalogError::SeriesNotFound);
    }
    let catalog = repo::catalog(&transaction)?;
    transaction.commit()?;
    Ok(catalog)
}

pub fn delete(data_dir: &Path, id: i64) -> Result<Catalog> {
    let mut connection = open(data_dir)?;
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let keys = repo::series_keys(&transaction, id)?;
    let child_covers = repo::content::cover_keys(&transaction, id)?;
    repo::delete_series(&transaction, id)?;
    super::preferences::prune_link_filters(&transaction)?;
    let catalog = repo::catalog(&transaction)?;
    transaction.commit()?;
    for key in child_covers
        .into_iter()
        .chain(keys.cover)
        .chain(keys.panorama)
        .chain(keys.banner.map(|banner| banner.key))
    {
        covers::remove(data_dir, &key);
    }
    Ok(catalog)
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{Engine, engine::general_purpose::STANDARD};
    use image::{DynamicImage, ImageFormat};
    use std::{fs, io::Cursor};
    use tempfile::tempdir;

    fn draft(title: &str) -> SaveSeries {
        SaveSeries {
            id: None,
            title: title.into(),
            genres: Vec::new(),
            description: String::new(),
            cover: CoverChange::Keep,
            panorama: CoverChange::Keep,
            banner: None,
            allow_duplicate: false,
        }
    }

    fn cover() -> Vec<u8> {
        image_bytes(4, 6)
    }

    fn image_bytes(width: u32, height: u32) -> Vec<u8> {
        let mut bytes = Cursor::new(Vec::new());
        DynamicImage::new_rgb8(width, height)
            .write_to(&mut bytes, ImageFormat::Png)
            .unwrap();
        bytes.into_inner()
    }

    #[test]
    fn saves_original_banner_and_framing_and_removes_only_its_managed_assets() {
        let dir = tempdir().unwrap();
        let root = dir.path().join("data");
        let external = dir.path().join("banner.png");
        let original = image_bytes(240, 100);
        fs::write(&external, &original).unwrap();
        let mut input = draft("Cabecera");
        input.cover = CoverChange::Replace {
            data: STANDARD.encode(cover()),
        };
        input.panorama = CoverChange::Replace {
            data: STANDARD.encode(cover()),
        };
        input.banner = Some(BannerDraft {
            image: CoverChange::Replace {
                data: STANDARD.encode(fs::read(&external).unwrap()),
            },
            x: 15,
            y: 73,
        });
        let series = save(&root, input).unwrap().series.remove(0);
        let first = series.banner.unwrap();
        assert_eq!(
            covers::banner(&root, &first.key),
            Some(("image/png", original.clone()))
        );
        assert!(covers::original(&root, &first.key).is_none());
        assert!(covers::banner(&root, series.cover_key.as_deref().unwrap()).is_none());
        assert!(covers::banner(&root, "../banner.png").is_none());

        let mut edit = draft("Cabecera editada");
        edit.id = Some(series.id);
        save(&root, edit).unwrap();
        let reopened = list(&root).unwrap().series.remove(0).banner.unwrap();
        assert_eq!(reopened.key, first.key);
        assert_eq!(
            (
                reopened.frame.x,
                reopened.frame.y,
                reopened.frame.width,
                reopened.frame.height
            ),
            (15, 73, 240, 100)
        );

        let edit_banner = |image, x, y| {
            let mut edit = draft("Cabecera editada");
            edit.id = Some(series.id);
            edit.banner = Some(BannerDraft { image, x, y });
            edit
        };
        assert_eq!(
            save(&root, edit_banner(CoverChange::Keep, 101, -1)).unwrap_err(),
            CatalogError::InvalidBannerPosition
        );
        let frame_change = save(&root, edit_banner(CoverChange::Keep, 0, 100))
            .unwrap()
            .series
            .remove(0)
            .banner
            .unwrap();
        assert_eq!(frame_change.key, first.key);
        assert_eq!((frame_change.frame.x, frame_change.frame.y), (0, 100));

        let new_image = image_bytes(360, 150);
        let replace = || CoverChange::Replace {
            data: STANDARD.encode(&new_image),
        };
        let connection = database::open(&root).unwrap();
        connection.execute_batch(
            "CREATE TRIGGER fail_banner BEFORE UPDATE OF banner_key ON series BEGIN SELECT RAISE(ABORT, 'test'); END;",
        ).unwrap();
        assert_eq!(
            save(&root, edit_banner(replace(), 50, 50)).unwrap_err(),
            CatalogError::CatalogUnavailable
        );
        assert_eq!(fs::read_dir(root.join("covers")).unwrap().count(), 3);
        assert!(covers::banner(&root, &first.key).is_some());
        connection
            .execute_batch("DROP TRIGGER fail_banner")
            .unwrap();

        let replacement = save(&root, edit_banner(replace(), 60, 40))
            .unwrap()
            .series
            .remove(0);
        let new = replacement.banner.unwrap();
        assert_eq!(replacement.cover_key, series.cover_key);
        assert_eq!(replacement.panorama_key, series.panorama_key);
        assert!(covers::banner(&root, &first.key).is_none());
        assert_eq!(
            covers::banner(&root, &new.key),
            Some(("image/png", new_image.clone()))
        );
        assert!(
            save(&root, edit_banner(CoverChange::Remove, 60, 40))
                .unwrap()
                .series[0]
                .banner
                .is_none()
        );
        assert!(covers::banner(&root, &new.key).is_none());
        save(&root, edit_banner(replace(), 60, 40)).unwrap();
        let mut other = draft("Otra");
        other.banner = Some(BannerDraft {
            image: replace(),
            x: 50,
            y: 50,
        });
        let other_key = save(&root, other)
            .unwrap()
            .series
            .into_iter()
            .find(|item| item.title == "Otra")
            .unwrap()
            .banner
            .unwrap()
            .key;
        delete(&root, series.id).unwrap();
        assert_eq!(fs::read_dir(root.join("covers")).unwrap().count(), 1);
        assert!(covers::banner(&root, &other_key).is_some());
        assert_eq!(fs::read(&external).unwrap(), original);
    }

    #[test]
    fn saves_reuses_updates_and_deletes_with_normalized_duplicate_confirmation() {
        let temp = tempdir().unwrap();
        let root = temp.path();
        let mut first = draft("Mi  Ánime");
        first.genres = vec!["Ciencia ficción".into(), "Drama".into()];
        let first = save(root, first).unwrap();
        let id = first.series[0].id;
        assert_eq!(first.series[0].genre_ids.len(), 2);

        let mut second = draft("MI ANIME");
        second.genres = vec!["ciencia ficcion".into(), "CIENCIA FICCIÓN".into()];
        assert_eq!(
            save(root, draft("mi anime")).unwrap_err(),
            CatalogError::DuplicateTitle
        );
        assert_eq!(list(root).unwrap().series.len(), 1);
        second.allow_duplicate = true;
        let catalog = save(root, second).unwrap();
        let other = catalog.series[1].id;
        assert_ne!(id, other);
        assert_eq!(catalog.genres.len(), 2);
        assert_eq!(catalog.series[1].genre_ids, [catalog.genres[0].id]);

        favorite(root, id, true).unwrap();
        let mut edit = draft("Otro título");
        edit.id = Some(id);
        edit.genres = vec!["Drama".into()];
        save(root, edit).unwrap();
        let reopened = list(root).unwrap();
        assert_eq!(reopened.series[1].title, "Otro título");
        assert!(reopened.series[1].favorite);
        assert_eq!(reopened.series[1].genre_ids, [reopened.genres[1].id]);
        assert!(!favorite(root, id, false).unwrap().series[1].favorite);
        assert_eq!(delete(root, id).unwrap().genres.len(), 2);
        assert_eq!(delete(root, id).unwrap_err(), CatalogError::SeriesNotFound);
    }

    #[test]
    fn copies_replaces_and_removes_only_managed_covers() {
        let temp = tempdir().unwrap();
        let root = temp.path().join("data");
        let external = temp.path().join("original.png");
        let bytes = cover();
        fs::write(&external, &bytes).unwrap();
        let replacement = || CoverChange::Replace {
            data: STANDARD.encode(fs::read(&external).unwrap()),
        };
        let mut input = draft("Serie ilustrada");
        input.cover = replacement();
        save(&root, input).unwrap();
        let catalog = list(&root).unwrap();
        let series = &catalog.series[0];
        let key = series.cover_key.as_deref().unwrap();
        assert_eq!(
            fs::read(root.join("covers").join(key).join("original")).unwrap(),
            bytes
        );
        assert!(covers::original(&root, key).is_some());
        assert!(covers::original(&root, "../original.png").is_none());

        let mut edit = draft(&series.title);
        edit.id = Some(series.id);
        edit.cover = replacement();
        let updated = save(&root, edit).unwrap();
        let next = updated.series[0].cover_key.as_deref().unwrap();
        assert_ne!(next, key);
        assert!(covers::original(&root, key).is_none());
        assert!(covers::original(&root, next).is_some());
        let mut edit = draft(&series.title);
        edit.id = Some(series.id);
        edit.cover = CoverChange::Remove;
        assert!(save(&root, edit).unwrap().series[0].cover_key.is_none());
        assert!(covers::original(&root, next).is_none());
        assert_eq!(fs::read(&external).unwrap(), bytes);
    }

    #[test]
    fn manages_panorama_independently_and_preserves_both_assets_on_failure() {
        let temp = tempdir().unwrap();
        let root = temp.path().join("data");
        let external = temp.path().join("panorama.png");
        let mut bytes = Cursor::new(Vec::new());
        DynamicImage::new_rgb8(1600, 900)
            .write_to(&mut bytes, ImageFormat::Png)
            .unwrap();
        fs::write(&external, bytes.get_ref()).unwrap();
        let replacement = || CoverChange::Replace {
            data: STANDARD.encode(fs::read(&external).unwrap()),
        };
        let mut input = draft("Serie");
        input.description = "Primera línea\nSegunda línea".into();
        input.cover = CoverChange::Replace {
            data: STANDARD.encode(cover()),
        };
        input.panorama = replacement();
        save(&root, input).unwrap();
        let reopened = list(&root).unwrap();
        let series = &reopened.series[0];
        let cover_key = series.cover_key.as_deref().unwrap();
        let first_panorama = series.panorama_key.as_deref().unwrap();
        assert_eq!(series.description, "Primera línea\nSegunda línea");
        let preview = covers::original(&root, first_panorama).unwrap();
        let image = image::load_from_memory(&preview).unwrap();
        assert_eq!((image.width(), image.height()), (1600, 900));

        let connection = database::open(&root).unwrap();
        connection.execute_batch(
            "CREATE TRIGGER fail_update BEFORE UPDATE ON series BEGIN SELECT RAISE(ABORT, 'test'); END;",
        ).unwrap();
        let mut edit = draft("Serie");
        edit.id = Some(series.id);
        edit.panorama = replacement();
        edit.cover = replacement();
        assert_eq!(
            save(&root, edit).unwrap_err(),
            CatalogError::CatalogUnavailable
        );
        assert_eq!(fs::read_dir(root.join("covers")).unwrap().count(), 2);
        assert!(covers::original(&root, cover_key).is_some());
        assert!(covers::original(&root, first_panorama).is_some());
        connection
            .execute_batch("DROP TRIGGER fail_update;")
            .unwrap();

        let mut edit = draft("Serie");
        edit.id = Some(series.id);
        edit.panorama = replacement();
        let updated = save(&root, edit).unwrap();
        let next_panorama = updated.series[0].panorama_key.as_deref().unwrap();
        assert_ne!(first_panorama, next_panorama);
        assert!(covers::original(&root, first_panorama).is_none());
        assert_eq!(updated.series[0].cover_key.as_deref(), Some(cover_key));

        let mut edit = draft("Serie");
        edit.id = Some(series.id);
        edit.panorama = CoverChange::Remove;
        assert!(save(&root, edit).unwrap().series[0].panorama_key.is_none());
        assert!(covers::original(&root, next_panorama).is_none());
        let mut edit = draft("Serie");
        edit.id = Some(series.id);
        edit.panorama = replacement();
        save(&root, edit).unwrap();
        delete(&root, series.id).unwrap();
        assert_eq!(fs::read_dir(root.join("covers")).unwrap().count(), 0);
        assert_eq!(fs::read(external).unwrap(), bytes.into_inner());
    }

    #[test]
    fn invalid_inputs_and_failed_writes_preserve_catalog_and_discard_new_cover() {
        let temp = tempdir().unwrap();
        let root = temp.path();
        assert_eq!(
            save(root, draft(" ")).unwrap_err(),
            CatalogError::InvalidTitle
        );
        let mut input = draft("Serie");
        input.description = "a".repeat(10_001);
        assert_eq!(
            save(root, input).unwrap_err(),
            CatalogError::InvalidSeriesDescription
        );
        let mut input = draft("Serie");
        input.cover = CoverChange::Replace {
            data: STANDARD.encode("not an image"),
        };
        assert_eq!(save(root, input).unwrap_err(), CatalogError::InvalidCover);
        let connection = database::open(root).unwrap();
        connection.execute_batch(
            "CREATE TRIGGER fail_genre BEFORE INSERT ON genres BEGIN SELECT RAISE(ABORT, 'test'); END;"
        ).unwrap();
        let mut input = draft("Serie");
        input.genres.push("Drama".into());
        input.cover = CoverChange::Replace {
            data: STANDARD.encode(cover()),
        };
        assert_eq!(
            save(root, input).unwrap_err(),
            CatalogError::CatalogUnavailable
        );
        assert!(list(root).unwrap().series.is_empty());
        assert_eq!(fs::read_dir(root.join("covers")).unwrap().count(), 0);
    }
}
