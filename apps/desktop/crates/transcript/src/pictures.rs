use crate::{
    TranscriptPane,
    media::{ATTACHMENTS, attachment_id},
};
use anyhow::{Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use desktop_core::{Client, checked, segment};
use gpui::{
    App, Context, Entity, Image, ImageCacheError, ImageFormat, ImageSource, RenderImage,
    SvgRenderer, Task, prelude::*,
};
use std::{
    collections::{HashSet, VecDeque},
    sync::Arc,
    time::Duration,
};

const IMAGE_LIMIT: usize = 32 * 1024 * 1024;
const MAX_PREVIEWS: usize = 96;
const CACHE_BYTES: usize = 64 * 1024 * 1024;
static LOAD_SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Source {
    File(String),
    Inline(Arc<str>),
}

impl Source {
    pub fn path(id: &str, thumbnail: bool) -> Result<String> {
        ensure!(crate::media::valid_id(id), "Invalid attachment");
        let suffix = if thumbnail { "?preview=1" } else { "" };
        Ok(format!("/v1/files/{}{suffix}", segment(id)))
    }

    pub async fn response(client: &Client, id: &str, thumbnail: bool) -> Result<reqwest::Response> {
        let path = Self::path(id, thumbnail)?;
        checked(client.request(reqwest::Method::GET, &path)?.send().await?).await
    }

    pub async fn bytes(mut response: reqwest::Response, limit: usize) -> Result<Vec<u8>> {
        ensure!(
            response
                .content_length()
                .is_none_or(|length| length <= limit as u64),
            "File too large to preview"
        );
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await? {
            ensure!(
                bytes.len() + chunk.len() <= limit,
                "File too large to preview"
            );
            bytes.extend_from_slice(&chunk);
        }
        Ok(bytes)
    }

    pub async fn image(&self, client: &Client, thumbnail: bool) -> Result<Image> {
        match self {
            Self::Inline(uri) => inline_image(uri),
            Self::File(id) => {
                let response = Self::response(client, id, thumbnail).await?;
                let mime = response
                    .headers()
                    .get("content-type")
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or_default()
                    .to_owned();
                decode(&mime, Self::bytes(response, IMAGE_LIMIT).await?)
            }
        }
    }

    pub async fn load(self, client: Client, thumbnail: bool, svg: SvgRenderer) -> Result<Picture> {
        let _slot = LOAD_SLOTS.acquire().await?;
        let image =
            tokio::time::timeout(Duration::from_secs(30), self.image(&client, thumbnail)).await??;
        tokio::task::spawn_blocking(move || {
            Ok(Picture {
                render: image.to_image_data(svg)?,
                original: Arc::new(image),
            })
        })
        .await?
    }
}

pub(crate) struct Picture {
    pub render: Arc<RenderImage>,
    pub original: Arc<Image>,
}

pub(crate) fn inline_image(uri: &str) -> Result<Image> {
    let (mime, b64) = uri
        .strip_prefix("data:image/")
        .and_then(|s| s.split_once(";base64,"))
        .ok_or_else(|| anyhow::anyhow!("Unsupported image"))?;
    ensure!(b64.len() <= IMAGE_LIMIT, "Image too large");
    decode(&format!("image/{mime}"), STANDARD.decode(b64)?)
}

fn decode(mime: &str, bytes: Vec<u8>) -> Result<Image> {
    let format = if bytes.starts_with(b"\x89PNG") {
        ImageFormat::Png
    } else if bytes.starts_with(b"\xff\xd8") {
        ImageFormat::Jpeg
    } else if bytes.starts_with(b"GIF8") {
        ImageFormat::Gif
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        ImageFormat::Webp
    } else {
        ImageFormat::from_mime_type(mime.split(';').next().unwrap_or_default())
            .ok_or_else(|| anyhow::anyhow!("Unknown image type"))?
    };
    Ok(Image::from_bytes(format, bytes))
}

pub(crate) type Loaded = Result<Arc<RenderImage>, ImageCacheError>;
struct Entry {
    source: Source,
    result: Option<Loaded>,
    waiting: HashSet<String>,
    last_draw: u64,
    _task: Task<()>,
}

impl Entry {
    fn release(self, cx: &mut App) {
        if let Some(Ok(image)) = self.result {
            cx.drop_image(image, None);
        }
    }
    fn cost(&self) -> usize {
        let Some(Ok(image)) = &self.result else {
            return 0;
        };
        let size = image.size(0);
        (size.width.0 as usize)
            .saturating_mul(size.height.0 as usize)
            .saturating_mul(4)
            .saturating_mul(image.frame_count())
    }
}

// GPUI's global asset cache retains completed loads indefinitely. Keep private
// thumbnails local to the pane, including the lifetime of outstanding requests.
pub(crate) struct Thumbnails {
    client: Client,
    entries: VecDeque<Entry>,
    draw: u64,
    bytes: usize,
}

struct LoadedRows(HashSet<String>);
impl gpui::EventEmitter<LoadedRows> for Thumbnails {}

impl Thumbnails {
    pub fn new(client: Client, cx: &mut Context<TranscriptPane>) -> Entity<Self> {
        let cache = cx.new(|cx: &mut Context<Self>| {
            cx.on_release(|cache, cx| {
                for entry in cache.entries.drain(..) {
                    entry.release(cx);
                }
            })
            .detach();
            Self {
                client,
                entries: VecDeque::new(),
                draw: 0,
                bytes: 0,
            }
        });
        cx.subscribe(&cache, |pane, _, loaded: &LoadedRows, cx| {
            for (index, row) in pane.rows.iter().enumerate() {
                if loaded.0.contains(row.id()) {
                    pane.list.remeasure_items(index..index + 1);
                }
            }
            cx.notify();
        })
        .detach();
        cache
    }

    pub fn begin_draw(&mut self, cx: &mut App) {
        // The previous pass identifies the rows that remained mounted even
        // when no new request arrived to trigger another eviction.
        self.trim(cx);
        self.draw += 1;
    }

    pub fn poster(&self, source: &Source) -> Option<Arc<RenderImage>> {
        self.entries
            .iter()
            .find(|entry| entry.source == *source)?
            .result
            .as_ref()?
            .as_ref()
            .ok()
            .cloned()
    }

    pub fn get(&mut self, source: Source, row: &str, cx: &mut Context<Self>) -> Option<Loaded> {
        if let Some(index) = self.entries.iter().position(|entry| entry.source == source) {
            let mut entry = self.entries.remove(index)?;
            entry.last_draw = self.draw;
            if entry.result.is_none() && !entry.waiting.contains(row) {
                entry.waiting.insert(row.into());
            }
            let result = entry.result.clone();
            self.entries.push_back(entry);
            return result;
        }
        let key = source.clone();
        let work = source
            .clone()
            .load(self.client.clone(), true, cx.svg_renderer());
        let task = desktop_ui::run(cx, work, move |cache, result, cx| {
            if let Some(entry) = cache.entries.iter_mut().find(|entry| entry.source == key) {
                entry.result = Some(result.map(|picture| picture.render).map_err(Into::into));
                cache.bytes = cache.bytes.saturating_add(entry.cost());
                cx.emit(LoadedRows(std::mem::take(&mut entry.waiting)));
                cache.trim(cx);
            }
        });
        self.entries.push_back(Entry {
            source,
            result: None,
            waiting: HashSet::from([row.to_owned()]),
            last_draw: self.draw,
            _task: task,
        });
        self.trim(cx);
        None
    }

    fn trim(&mut self, cx: &mut App) {
        while let Some(entry) = evict(&mut self.entries, self.draw, &mut self.bytes) {
            entry.release(cx);
        }
    }
}

// Never cancel an in-flight thumbnail that the current pass just requested.
// A large visible table can exceed the retention budget until it scrolls away.
fn evict(entries: &mut VecDeque<Entry>, draw: u64, bytes: &mut usize) -> Option<Entry> {
    if (entries.len() <= MAX_PREVIEWS && *bytes <= CACHE_BYTES)
        || entries.front()?.last_draw == draw
    {
        return None;
    }
    let entry = entries.pop_front()?;
    *bytes = bytes.saturating_sub(entry.cost());
    Some(entry)
}

pub(crate) fn markdown_image(cache: &Entity<Thumbnails>, row: &str, target: &str) -> ImageSource {
    if !target.starts_with(ATTACHMENTS)
        && (target.starts_with("https://") || target.starts_with("http://"))
    {
        return ImageSource::from(target.to_owned());
    }
    let source = attachment_id(target).map(Source::File).or_else(|| {
        target
            .starts_with("data:image/")
            .then(|| Source::Inline(target.into()))
    });
    let cache = cache.clone();
    let row = row.to_owned();
    ImageSource::Custom(Arc::new(move |_, cx| {
        let Some(source) = &source else {
            return Some(Err(ImageCacheError::Asset("Unsupported image".into())));
        };
        cache.update(cx, |cache, cx| cache.get(source.clone(), &row, cx))
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_large_table_cannot_evict_its_own_pending_previews() {
        let mut entries = (0..MAX_PREVIEWS + 2)
            .map(|n| Entry {
                source: Source::File(n.to_string()),
                result: None,
                last_draw: 1,
                waiting: HashSet::new(),
                _task: Task::ready(()),
            })
            .collect::<VecDeque<_>>();
        let mut bytes = 0;
        assert!(evict(&mut entries, 1, &mut bytes).is_none());
        entries[2].last_draw = 2;
        assert_eq!(
            evict(&mut entries, 2, &mut bytes).unwrap().source,
            Source::File("0".into())
        );
        assert_eq!(
            evict(&mut entries, 2, &mut bytes).unwrap().source,
            Source::File("1".into())
        );
        assert!(evict(&mut entries, 2, &mut bytes).is_none());
        bytes = CACHE_BYTES + 1;
        assert!(evict(&mut entries, 2, &mut bytes).is_none());
        assert!(evict(&mut entries, 3, &mut bytes).is_some());
    }

    #[test]
    fn inline_png_reaches_the_renderer_and_unsupported_data_is_rejected() {
        let uri = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
        let image = inline_image(uri).unwrap();
        let rendered = image.to_image_data(SvgRenderer::new(Arc::new(()))).unwrap();
        assert_eq!(rendered.size(0).width.0, 1);
        assert_eq!(rendered.size(0).height.0, 1);
        for invalid in [
            "data:text/html;base64,YWJj",
            "data:image/png;base64,???",
            "file:///private.png",
        ] {
            assert!(inline_image(invalid).is_err());
        }
    }

    #[test]
    fn thumbnail_and_original_use_distinct_server_routes_with_one_encoded_id() {
        let id = attachment_id("https://attachments.codevisor.invalid/a%20b%23c?name=image.png")
            .unwrap();
        assert_eq!(
            Source::path(&id, true).unwrap(),
            "/v1/files/a%20b%23c?preview=1"
        );
        assert_eq!(Source::path(&id, false).unwrap(), "/v1/files/a%20b%23c");
        for invalid in ["..", "a/b", "a\\b", "a\0b"] {
            assert!(Source::path(invalid, false).is_err());
        }
    }
}
