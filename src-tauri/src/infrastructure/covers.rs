use std::{
    fs,
    io::{Cursor, Read},
    path::{Path, PathBuf},
};

use base64::{Engine, engine::general_purpose::STANDARD};
use image::{ImageFormat, ImageReader, Limits};
use serde::Deserialize;
use uuid::Uuid;

pub(crate) const MAX_BYTES: usize = 12 * 1024 * 1024;
pub(crate) const ORIGINAL_FILE: &str = "original";
pub(crate) const LEGACY_THUMBNAIL: &str = "thumbnail.webp";

#[derive(Debug, PartialEq, Eq)]
pub enum CoverError {
    Invalid,
    TooLarge,
    Unavailable,
}

pub struct Cover {
    original: Vec<u8>,
    filename: &'static str,
    dimensions: (u32, u32),
}

pub(crate) const BANNER_FILE: &str = "banner";

pub(crate) fn image_format(bytes: &[u8]) -> Result<ImageFormat, CoverError> {
    match image::guess_format(bytes) {
        Ok(format @ (ImageFormat::Jpeg | ImageFormat::Png | ImageFormat::WebP)) => Ok(format),
        _ => Err(CoverError::Invalid),
    }
}

pub(crate) fn image_reader(bytes: &[u8], format: ImageFormat) -> ImageReader<Cursor<&[u8]>> {
    let mut reader = ImageReader::with_format(Cursor::new(bytes), format);
    let mut limits = Limits::default();
    limits.max_image_width = Some(6000);
    limits.max_image_height = Some(6000);
    limits.max_alloc = Some(192 * 1024 * 1024);
    reader.limits(limits);
    reader
}

pub(crate) fn image_dimensions(
    bytes: &[u8],
    format: ImageFormat,
) -> Result<(u32, u32), CoverError> {
    let (width, height) = image_reader(bytes, format)
        .into_dimensions()
        .map_err(|_| CoverError::Invalid)?;
    if width == 0 || height == 0 {
        return Err(CoverError::Invalid);
    }
    if width > 6000 || height > 6000 || u64::from(width) * u64::from(height) > 24_000_000 {
        return Err(CoverError::TooLarge);
    }
    Ok((width, height))
}

pub(crate) fn validate_original(bytes: &[u8]) -> Result<(ImageFormat, (u32, u32)), CoverError> {
    if bytes.len() > MAX_BYTES {
        return Err(CoverError::TooLarge);
    }
    let format = image_format(bytes)?;
    let dimensions = image_dimensions(bytes, format)?;
    image_reader(bytes, format)
        .decode()
        .map_err(|_| CoverError::Invalid)?;
    Ok((format, dimensions))
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum CoverChange {
    Keep,
    Remove,
    Replace { data: String },
}

pub enum PreparedCover {
    Keep,
    Remove,
    Replace(Cover),
}

impl CoverChange {
    pub fn prepare(self) -> Result<PreparedCover, CoverError> {
        self.prepare_source(ORIGINAL_FILE)
    }

    pub fn prepare_banner(self) -> Result<PreparedCover, CoverError> {
        self.prepare_source(BANNER_FILE)
    }

    fn prepare_source(self, filename: &'static str) -> Result<PreparedCover, CoverError> {
        Ok(match self {
            Self::Keep => PreparedCover::Keep,
            Self::Remove => PreparedCover::Remove,
            Self::Replace { data } => PreparedCover::Replace(Cover::decode(&data, filename)?),
        })
    }
}

impl PreparedCover {
    pub fn dimensions(&self) -> Option<(u32, u32)> {
        match self {
            Self::Replace(cover) => Some(cover.dimensions),
            _ => None,
        }
    }

    pub fn persist<T, E: From<CoverError>>(
        self,
        data_dir: &Path,
        previous: Option<&str>,
        write: impl FnOnce(Option<&str>) -> Result<T, E>,
    ) -> Result<T, E> {
        let new_key = match &self {
            Self::Replace(cover) => Some(cover.store(data_dir)?),
            _ => None,
        };
        let chosen = match self {
            Self::Keep => previous,
            Self::Remove => None,
            Self::Replace(_) => new_key.as_deref(),
        };
        let result = write(chosen);
        if result.is_ok() {
            if let Some(key) = previous.filter(|_| previous != chosen) {
                remove(data_dir, key);
            }
        } else if let Some(key) = new_key {
            remove(data_dir, &key);
        }
        result
    }
}

impl Cover {
    fn decode(encoded: &str, filename: &'static str) -> Result<Self, CoverError> {
        use CoverError::*;
        if encoded.len() > MAX_BYTES.div_ceil(3) * 4 {
            return Err(TooLarge);
        }
        let original = STANDARD.decode(encoded).map_err(|_| Invalid)?;
        let (_, dimensions) = validate_original(&original)?;
        Ok(Self {
            original,
            filename,
            dimensions,
        })
    }

    pub fn store(&self, data_dir: &Path) -> Result<String, CoverError> {
        let key = Uuid::new_v4().to_string();
        let root = data_dir.join("covers");
        let folder = root.join(&key);
        fs::create_dir_all(&root).map_err(|_| CoverError::Unavailable)?;
        managed_root(data_dir).ok_or(CoverError::Unavailable)?;
        fs::create_dir(&folder).map_err(|_| CoverError::Unavailable)?;
        if fs::write(folder.join(self.filename), &self.original).is_err() {
            remove(data_dir, &key);
            return Err(CoverError::Unavailable);
        }
        Ok(key)
    }
}

pub(crate) fn valid_key(key: &str) -> bool {
    Uuid::parse_str(key).is_ok_and(|id| id.get_version_num() == 4 && id.to_string() == key)
}

pub fn remove(data_dir: &Path, key: &str) {
    if valid_key(key)
        && let Some(root) = managed_root(data_dir)
    {
        let _ = fs::remove_dir_all(root.join(key));
    }
}

pub(crate) fn managed_root(data_dir: &Path) -> Option<PathBuf> {
    let root = data_dir.canonicalize().ok()?.join("covers");
    (root.canonicalize().ok()? == root).then_some(root)
}

pub(crate) fn asset_folder(data_dir: &Path, key: &str) -> Option<PathBuf> {
    if !valid_key(key) {
        return None;
    }
    let folder = managed_root(data_dir)?.join(key);
    (folder.canonicalize().ok()? == folder && folder.is_dir()).then_some(folder)
}

pub(crate) fn read_asset(folder: &Path, filename: &str, limit: usize) -> Option<Vec<u8>> {
    let path = folder.join(filename);
    let resolved = path.canonicalize().ok()?;
    if resolved != path || !resolved.is_file() {
        return None;
    }
    let file = fs::File::open(resolved).ok()?;
    let mut bytes = Vec::new();
    file.take(limit as u64 + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() <= limit).then_some(bytes)
}

pub(crate) fn read_original(folder: &Path, filename: &str) -> Option<(ImageFormat, Vec<u8>)> {
    let bytes = read_asset(folder, filename, MAX_BYTES)?;
    let format = image_format(&bytes).ok()?;
    image_dimensions(&bytes, format).ok()?;
    Some((format, bytes))
}

pub fn banner(data_dir: &Path, key: &str) -> Option<(&'static str, Vec<u8>)> {
    let (format, bytes) = read_original(&asset_folder(data_dir, key)?, BANNER_FILE)?;
    Some((format.to_mime_type(), bytes))
}

pub fn banner_dimensions(data_dir: &Path, key: &str) -> Option<(u32, u32)> {
    let (format, bytes) = read_original(&asset_folder(data_dir, key)?, BANNER_FILE)?;
    image_dimensions(&bytes, format).ok()
}

#[cfg(test)]
pub(crate) fn original(data_dir: &Path, key: &str) -> Option<Vec<u8>> {
    read_original(&asset_folder(data_dir, key)?, ORIGINAL_FILE).map(|(_, bytes)| bytes)
}
