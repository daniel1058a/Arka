use std::{
    collections::HashSet,
    io::{BufWriter, Cursor, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, RwLock, mpsc},
    thread,
};

use image::{
    DynamicImage, ImageDecoder, ImageEncoder, ImageFormat,
    codecs::{
        jpeg::JpegEncoder,
        png::PngDecoder,
        webp::{WebPDecoder, WebPEncoder},
    },
    imageops::FilterType,
};
use serde::Serialize;
use sha2::{Digest, Sha256};
use tempfile::NamedTempFile;

use crate::infrastructure::covers::{
    BANNER_FILE, LEGACY_THUMBNAIL, MAX_BYTES, ORIGINAL_FILE, asset_folder, image_dimensions,
    image_format, image_reader, read_asset, read_original,
};

pub(crate) const CACHE_LIMIT: usize = 32 * 1024 * 1024;
const CHECKSUM_SIZE: usize = 32;
const QUEUE_SIZE: usize = 128;

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Variant {
    Thumbnail,
    Detail,
    Panorama,
    Home,
}

impl Variant {
    pub(crate) const ALL: [Self; 4] = [Self::Thumbnail, Self::Detail, Self::Panorama, Self::Home];

    pub fn from_query(query: Option<&str>) -> Option<Self> {
        match query.map(|query| query.strip_suffix("&ready=1").unwrap_or(query)) {
            None | Some("variant=thumbnail") => Some(Self::Thumbnail),
            Some("variant=detail") => Some(Self::Detail),
            Some("variant=panorama") => Some(Self::Panorama),
            Some("variant=home") => Some(Self::Home),
            _ => None,
        }
    }

    fn original(self) -> &'static str {
        match self {
            Self::Home => BANNER_FILE,
            _ => ORIGINAL_FILE,
        }
    }

    fn dimensions(self) -> (u32, u32) {
        match self {
            Self::Thumbnail => (320, 480),
            Self::Detail => (800, 1200),
            Self::Panorama | Self::Home => (1920, 1920),
        }
    }

    // Bump the version when changing the dimensions, encoding or cache format.
    pub(crate) fn filename(self) -> &'static str {
        match self {
            Self::Thumbnail => "thumbnail-v1.cache",
            Self::Detail => "detail-v1.cache",
            Self::Panorama => "panorama-v1.cache",
            Self::Home => "home-v1.cache",
        }
    }
}

#[derive(Clone, Debug, Eq, Hash, PartialEq, Serialize)]
pub struct Job {
    key: String,
    variant: Variant,
}

type Source = (ImageFormat, Vec<u8>);

enum Cached {
    Original,
    Image(Source),
}

fn cached(folder: &Path, variant: Variant) -> Option<Cached> {
    decode_cache(read_asset(folder, variant.filename(), CACHE_LIMIT)?)
}

fn decode_cache(mut bytes: Vec<u8>) -> Option<Cached> {
    let checksum = bytes.len().checked_sub(CHECKSUM_SIZE)?;
    if Sha256::digest(&bytes[..checksum])[..] != bytes[checksum..] {
        return None;
    }
    bytes.truncate(checksum);
    if bytes == [0] {
        return Some(Cached::Original);
    }
    let format = image_format(&bytes).ok()?;
    matches!(format, ImageFormat::Jpeg | ImageFormat::WebP)
        .then_some(Cached::Image((format, bytes)))
}

pub(crate) fn valid_cache(bytes: Vec<u8>) -> bool {
    match decode_cache(bytes) {
        Some(Cached::Original) => true,
        Some(Cached::Image((format, bytes))) => image_reader(&bytes, format).decode().is_ok(),
        None => false,
    }
}

fn publish(folder: &Path, variant: Variant, bytes: &[u8]) -> std::io::Result<()> {
    // Stage outside the asset folder so a concurrent removal cannot resurrect it.
    let mut temp = NamedTempFile::new_in(folder.parent().expect("asset folder has a root"))?;
    {
        let mut writer = BufWriter::new(temp.as_file_mut());
        writer.write_all(bytes)?;
        writer.write_all(&Sha256::digest(bytes))?;
        writer.flush()?;
    }
    temp.persist(folder.join(variant.filename()))?;
    Ok(())
}

fn animated(bytes: &[u8], format: ImageFormat) -> image::ImageResult<bool> {
    let input = Cursor::new(bytes);
    match format {
        ImageFormat::Png => PngDecoder::new(input)?.is_apng(),
        ImageFormat::WebP => Ok(WebPDecoder::new(input)?.has_animation()),
        _ => Ok(false),
    }
}

fn derive(
    bytes: &[u8],
    format: ImageFormat,
    variant: Variant,
) -> image::ImageResult<Option<Vec<u8>>> {
    let (width, height) = variant.dimensions();
    let mut decoder = image_reader(bytes, format).into_decoder()?;
    let orientation = decoder.orientation()?;
    let (source_width, source_height) = decoder.dimensions();
    let (display_width, display_height) = if orientation.to_exif() >= 5 {
        (source_height, source_width)
    } else {
        (source_width, source_height)
    };
    if (display_width <= width && display_height <= height) || animated(bytes, format)? {
        return Ok(None);
    }
    let profile = decoder.icc_profile()?;
    if profile
        .as_ref()
        .is_some_and(|profile| profile.get(16..20) != Some(b"RGB "))
    {
        // The WebP encoder and JPEG RGB output cannot carry a different color space.
        return Ok(None);
    }
    let mut source = DynamicImage::from_decoder(decoder)?;
    source.apply_orientation(orientation);
    let resized = resize(source, width, height);
    let mut output = Vec::new();
    if format == ImageFormat::Jpeg {
        let mut encoder = JpegEncoder::new_with_quality(&mut output, 95);
        if let Some(profile) = profile {
            encoder
                .set_icc_profile(profile)
                .map_err(image::ImageError::Unsupported)?;
        }
        encoder.encode_image(&resized)?;
    } else {
        let mut encoder = WebPEncoder::new_lossless(&mut output);
        if let Some(profile) = profile {
            encoder
                .set_icc_profile(profile)
                .map_err(image::ImageError::Unsupported)?;
        }
        let rgba = resized.into_rgba8();
        encoder.write_image(
            rgba.as_raw(),
            rgba.width(),
            rgba.height(),
            image::ExtendedColorType::Rgba8,
        )?;
    }
    Ok(Some(output))
}

fn resize(source: DynamicImage, width: u32, height: u32) -> DynamicImage {
    if !source.color().has_alpha() {
        return source.resize(width, height, FilterType::Lanczos3);
    }
    // Resample premultiplied alpha to avoid blending hidden RGB into visible edges.
    let mut rgba = source.into_rgba8();
    for pixel in rgba.pixels_mut() {
        let alpha = u16::from(pixel[3]);
        for channel in &mut pixel.0[..3] {
            *channel = ((u16::from(*channel) * alpha + 127) / 255) as u8;
        }
    }
    let mut resized = DynamicImage::ImageRgba8(rgba)
        .resize(width, height, FilterType::Lanczos3)
        .into_rgba8();
    for pixel in resized.pixels_mut().filter(|pixel| pixel[3] != 0) {
        let alpha = u16::from(pixel[3]);
        for channel in &mut pixel.0[..3] {
            *channel = ((u16::from(*channel) * 255 + alpha / 2) / alpha).min(255) as u8;
        }
    }
    DynamicImage::ImageRgba8(resized)
}

fn generate(root: &Path, job: &Job) -> Option<()> {
    let folder = asset_folder(root, &job.key)?;
    if cached(&folder, job.variant).is_some() {
        return None;
    }
    let (format, original) = read_original(&folder, job.variant.original())?;
    write_variant(&folder, job.variant, format, &original)
        .ok()?
        .then_some(())
}

pub(crate) fn write_variant(
    folder: &Path,
    variant: Variant,
    format: ImageFormat,
    original: &[u8],
) -> image::ImageResult<bool> {
    match derive(original, format, variant)? {
        Some(bytes) if bytes.len() <= CACHE_LIMIT - CHECKSUM_SIZE => {
            publish(folder, variant, &bytes)?;
            Ok(true)
        }
        _ => {
            publish(folder, variant, &[0])?;
            Ok(false)
        }
    }
}

pub struct ImageQueue {
    sender: mpsc::SyncSender<Job>,
    pending: Arc<Mutex<HashSet<Job>>>,
}

impl ImageQueue {
    pub fn new(
        root: PathBuf,
        gate: Arc<RwLock<()>>,
        on_ready: impl Fn(Job) + Send + 'static,
    ) -> std::io::Result<Self> {
        let (sender, receiver) = mpsc::sync_channel(QUEUE_SIZE);
        let pending = Arc::new(Mutex::new(HashSet::new()));
        let active = Arc::clone(&pending);
        thread::Builder::new()
            .name("mylist-images".into())
            .spawn(move || {
                while let Ok(job) = receiver.recv() {
                    let ready = gate
                        .read()
                        .ok()
                        .and_then(|_operation| generate(&root, &job));
                    if let Ok(mut active) = active.lock() {
                        active.remove(&job);
                    }
                    if ready.is_some() {
                        on_ready(job);
                    }
                }
            })?;
        Ok(Self { sender, pending })
    }

    fn enqueue(&self, job: Job) {
        if let Ok(mut pending) = self.pending.lock()
            && pending.insert(job.clone())
            && self.sender.try_send(job.clone()).is_err()
        {
            pending.remove(&job);
        }
    }
}

pub fn load(
    root: &Path,
    key: &str,
    variant: Variant,
    queue: Option<&ImageQueue>,
) -> Option<(&'static str, Vec<u8>)> {
    let folder = asset_folder(root, key)?;
    let original = || read_original(&folder, variant.original());
    let source = match cached(&folder, variant) {
        Some(Cached::Image(variant)) => Some(variant),
        Some(Cached::Original) => original(),
        None => {
            let source = original();
            if source.is_some()
                && let Some(queue) = queue
            {
                queue.enqueue(Job {
                    key: key.into(),
                    variant,
                });
            }
            source
        }
    }
    .or_else(|| {
        // A previously imported thumbnail can still be displayed if its source is unavailable.
        (variant != Variant::Home)
            .then(|| read_asset(&folder, LEGACY_THUMBNAIL, MAX_BYTES))
            .flatten()
            .filter(|bytes| image_dimensions(bytes, ImageFormat::WebP).is_ok())
            .map(|bytes| (ImageFormat::WebP, bytes))
    })?;
    Some((source.0.to_mime_type(), source.1))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::infrastructure::covers::{CoverChange, CoverError};
    use base64::{Engine, engine::general_purpose::STANDARD};
    use image::{Rgba, RgbaImage};
    use std::{fs, time::Duration};
    use tempfile::tempdir;

    fn png(width: u32, height: u32) -> Vec<u8> {
        let pixels = RgbaImage::from_fn(width, height, |x, _| {
            if x < width / 2 {
                Rgba([255, 0, 0, 255])
            } else {
                Rgba([0, 0, 255, 0])
            }
        });
        let mut bytes = Cursor::new(Vec::new());
        DynamicImage::ImageRgba8(pixels)
            .write_to(&mut bytes, ImageFormat::Png)
            .unwrap();
        bytes.into_inner()
    }

    fn import(root: &Path, bytes: &[u8], previous: Option<&str>) -> String {
        CoverChange::Replace {
            data: STANDARD.encode(bytes),
        }
        .prepare()
        .unwrap()
        .persist::<_, CoverError>(root, previous, |key| Ok(key.unwrap().to_owned()))
        .unwrap()
    }

    #[test]
    fn derives_each_size_without_cropping_and_keeps_transparency() {
        let portrait = png(1000, 1500);
        let wide = png(2200, 440);
        for (source, variant, size) in [
            (&portrait, Variant::Thumbnail, (320, 480)),
            (&portrait, Variant::Detail, (800, 1200)),
            (&wide, Variant::Panorama, (1920, 384)),
            (&wide, Variant::Home, (1920, 384)),
        ] {
            let bytes = derive(source, ImageFormat::Png, variant).unwrap().unwrap();
            assert_eq!(image_format(&bytes), Ok(ImageFormat::WebP));
            let resized = image::load_from_memory(&bytes).unwrap().into_rgba8();
            assert_eq!(resized.dimensions(), size);
            assert_eq!(resized.get_pixel(0, 0).0, [255, 0, 0, 255]);
            assert_eq!(resized.get_pixel(size.0 - 1, 0)[3], 0);
            let edge = resized.get_pixel(size.0 / 2, size.1 / 2);
            assert!(edge[0] >= 240 && edge[2] == 0 && (1..255).contains(&edge[3]));
        }
    }

    #[test]
    fn keeps_small_originals_without_creating_an_enlarged_copy() {
        let root = tempdir().unwrap();
        let bytes = png(200, 420);
        let key = import(root.path(), &bytes, None);
        let job = Job {
            key: key.clone(),
            variant: Variant::Thumbnail,
        };
        let folder = asset_folder(root.path(), &key).unwrap();
        assert!(cached(&folder, job.variant).is_none());
        assert_eq!(generate(root.path(), &job), None);
        assert!(matches!(
            cached(&folder, job.variant),
            Some(Cached::Original)
        ));
        assert_eq!(
            load(root.path(), &key, job.variant, None),
            Some(("image/png", bytes))
        );
    }

    #[test]
    fn preserves_exif_orientation_when_encoding_a_jpeg_derivative() {
        let mut bytes = Vec::new();
        let mut encoder = JpegEncoder::new_with_quality(&mut bytes, 100);
        // A little-endian EXIF orientation tag with the value 6 (90° clockwise).
        encoder
            .set_exif_metadata(vec![
                b'I', b'I', 42, 0, 8, 0, 0, 0, 1, 0, 0x12, 1, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0,
                0, 0,
            ])
            .unwrap();
        encoder
            .encode_image(&DynamicImage::new_rgb8(700, 200))
            .unwrap();
        let derived = derive(&bytes, ImageFormat::Jpeg, Variant::Thumbnail)
            .unwrap()
            .unwrap();
        assert_eq!(image_format(&derived), Ok(ImageFormat::Jpeg));
        assert_eq!(
            image_dimensions(&derived, ImageFormat::Jpeg),
            Ok((137, 480))
        );
    }

    #[test]
    fn retains_animated_png_frames_in_the_original() {
        // A 700 × 2 APNG with two different frames, larger than the thumbnail bounds.
        let png = STANDARD
            .decode(concat!(
                "iVBORw0KGgoAAAANSUhEUgAAArwAAAACCAIAAAA1h5g4AAAACGFjVEwAAAACAAAAAPONk3AAAAAa",
                "ZmNUTAAAAAAAAAK8AAAAAgAAAAAAAAAAAAEACgAAGTApVAAAABtJREFUeJztwTEBAAAAwqD1T20JT6",
                "AAAAAAXgYQagABEcpDJAAAABpmY1RMAAAAAQAAArwAAAACAAAAAAAAAAAAAQAKAACCQ8OAAAAAJm",
                "ZkQVQAAAACeJztzjENAAAIA7BJRzoW9hGSVkEzAACFXAcAgB8WxnQ0eQW+HMEAAAAASUVORK5CYII=",
            ))
            .unwrap();
        let root = tempdir().unwrap();
        let key = import(root.path(), &png, None);
        let job = Job {
            key: key.clone(),
            variant: Variant::Thumbnail,
        };
        assert_eq!(generate(root.path(), &job), None);
        let folder = asset_folder(root.path(), &key).unwrap();
        assert!(matches!(
            cached(&folder, job.variant),
            Some(Cached::Original)
        ));
        assert_eq!(
            load(root.path(), &key, job.variant, None),
            Some(("image/png", png))
        );
    }

    #[test]
    fn validates_imports_and_rejects_corrupt_or_unsupported_bytes() {
        for invalid in [&b"GIF89a"[..], &b"\x89PNG\r\n\x1a\n"[..]] {
            assert!(matches!(
                (CoverChange::Replace {
                    data: STANDARD.encode(invalid)
                })
                .prepare(),
                Err(CoverError::Invalid)
            ));
        }
        let root = tempdir().unwrap();
        assert!(load(root.path(), "../original", Variant::Thumbnail, None).is_none());
    }

    #[test]
    fn returns_original_while_queued_then_reuses_and_recovers_the_variant() {
        let root = tempdir().unwrap();
        let bytes = png(800, 400);
        let key = import(root.path(), &bytes, None);
        let folder = asset_folder(root.path(), &key).unwrap();
        let variant = Variant::Thumbnail;
        let job = Job {
            key: key.clone(),
            variant,
        };
        let cache = folder.join(variant.filename());
        let gate = Arc::new(RwLock::new(()));
        let (ready, updates) = mpsc::channel();
        let queue = ImageQueue::new(root.path().into(), gate.clone(), move |job| {
            ready.send(job).unwrap();
        })
        .unwrap();
        let paused = gate.write().unwrap();
        for _ in 0..3 {
            assert_eq!(
                load(root.path(), &key, variant, Some(&queue)),
                Some(("image/png", bytes.clone()))
            );
        }
        assert_eq!(queue.pending.lock().unwrap().len(), 1);
        assert!(!cache.exists());
        drop(paused);
        assert_eq!(updates.recv_timeout(Duration::from_secs(20)).unwrap(), job);
        let optimized = load(root.path(), &key, variant, Some(&queue)).unwrap();
        assert_eq!(optimized.0, "image/webp");
        assert_eq!(generate(root.path(), &job), None);
        assert!(queue.pending.lock().unwrap().is_empty());
        for corrupt in [true, false] {
            if corrupt {
                let mut data = fs::read(&cache).unwrap();
                data[12] ^= 32;
                fs::write(&cache, data).unwrap();
            } else {
                fs::remove_file(&cache).unwrap();
            }
            assert_eq!(
                load(root.path(), &key, variant, Some(&queue)),
                Some(("image/png", bytes.clone()))
            );
            assert_eq!(updates.recv_timeout(Duration::from_secs(20)).unwrap(), job);
            assert_eq!(
                load(root.path(), &key, variant, Some(&queue)),
                Some(optimized.clone())
            );
        }
        assert_eq!(fs::read(folder.join(ORIGINAL_FILE)).unwrap(), bytes);
    }

    #[test]
    fn serves_previously_imported_images_and_invalidates_on_replacement() {
        let root = tempdir().unwrap();
        let bytes = png(700, 500);
        let old = import(root.path(), &bytes, None);
        let folder = asset_folder(root.path(), &old).unwrap();
        let legacy = derive(&bytes, ImageFormat::Png, Variant::Thumbnail)
            .unwrap()
            .unwrap();
        fs::write(folder.join(LEGACY_THUMBNAIL), &legacy).unwrap();
        let variant = Variant::Thumbnail;
        let job = Job {
            key: old.clone(),
            variant,
        };
        assert_eq!(
            load(root.path(), &old, variant, None),
            Some(("image/png", bytes))
        );
        assert_eq!(generate(root.path(), &job), Some(()));
        let new_bytes = png(1000, 500);
        let new = import(root.path(), &new_bytes, Some(&old));
        assert_ne!(old, new);
        assert!(!folder.exists());
        assert_eq!(generate(root.path(), &job), None);
        assert_eq!(
            load(root.path(), &new, variant, None),
            Some(("image/png", new_bytes))
        );
    }
}
