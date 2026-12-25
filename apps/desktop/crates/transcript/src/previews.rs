use crate::{TranscriptPane, excerpt::Excerpt, pictures::Source};
use anyhow::Result;
use desktop_core::{Client, ServerError};
use gpui::{App, Context, Entity, ImageCacheError, RenderImage, Task, prelude::*};
use std::{
    collections::{HashSet, VecDeque},
    sync::Arc,
    time::Duration,
};

const MAX_PREVIEWS: usize = 96;
const CACHE_BYTES: usize = 64 * 1024 * 1024;
static LOAD_SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);

pub(crate) type Thumbnails = Cache<Arc<RenderImage>>;
pub(crate) type TextPreviews = Cache<Excerpt>;

#[derive(Clone, PartialEq, Eq)]
pub(crate) enum Thumbnail {
    Media(Source, String),
    Model(desktop_media::preview::ModelPoster),
}

pub(crate) trait Preview: Clone + Send + 'static {
    type Key: Clone + Eq + Send + 'static;

    fn load(key: Self::Key, client: Client) -> impl Future<Output = Result<Self>> + Send;
    fn cost(&self) -> usize;
    fn release(self, _: &mut App) {}
}

impl Preview for Arc<RenderImage> {
    type Key = Thumbnail;

    async fn load(key: Self::Key, client: Client) -> Result<Self> {
        match key {
            Thumbnail::Media(source, name) => source.thumbnail(name, client).await,
            Thumbnail::Model(poster) => poster.load(&client).await,
        }
    }

    fn cost(&self) -> usize {
        let size = self.size(0);
        (size.width.0 as usize)
            .saturating_mul(size.height.0 as usize)
            .saturating_mul(4)
            .saturating_mul(self.frame_count())
    }

    fn release(self, cx: &mut App) {
        cx.drop_image(self, None);
    }
}

impl Preview for Excerpt {
    type Key = (String, String);

    async fn load((id, name): Self::Key, client: Client) -> Result<Self> {
        Self::load(&client, &id, &name).await
    }

    fn cost(&self) -> usize {
        self.byte_cost()
    }
}

fn retry_delay(error: &anyhow::Error, attempt: u32) -> Option<Duration> {
    let transient = error
        .downcast_ref::<ServerError>()
        .is_some_and(|e| e.status.is_server_error())
        || error
            .downcast_ref::<reqwest::Error>()
            .is_some_and(|e| e.is_connect() || e.is_timeout() || e.is_body())
        || error.is::<tokio::time::error::Elapsed>();
    (transient && attempt < 3).then(|| Duration::from_secs(1 << attempt))
}

async fn load<T: Preview>(key: T::Key, client: Client) -> Result<T> {
    let mut attempt = 0;
    loop {
        let result = {
            let _slot = LOAD_SLOTS.acquire().await?;
            tokio::time::timeout(
                Duration::from_secs(30),
                T::load(key.clone(), client.clone()),
            )
            .await
            .map_err(anyhow::Error::from)
            .and_then(|value| value)
        };
        let Some(delay) = result
            .as_ref()
            .err()
            .and_then(|error| retry_delay(error, attempt))
        else {
            return result;
        };
        tokio::time::sleep(delay).await;
        attempt += 1;
    }
}

fn over_limit() -> ImageCacheError {
    ImageCacheError::Asset("Preview limit reached".into())
}

struct Entry<T: Preview> {
    source: T::Key,
    result: Option<Result<T, ImageCacheError>>,
    waiting: HashSet<String>,
    last_draw: u64,
    _task: Task<()>,
}

impl<T: Preview> Entry<T> {
    fn release(self, cx: &mut App) {
        if let Some(Ok(value)) = self.result {
            value.release(cx);
        }
    }

    fn cost(&self) -> usize {
        self.result
            .as_ref()
            .and_then(|v| v.as_ref().ok())
            .map_or(0, Preview::cost)
    }
}

pub(crate) struct Cache<T: Preview> {
    client: Client,
    entries: VecDeque<Entry<T>>,
    draw: u64,
    bytes: usize,
}

struct LoadedRows(HashSet<String>);
impl<T: Preview> gpui::EventEmitter<LoadedRows> for Cache<T> {}

impl<T: Preview> Cache<T> {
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

    pub fn retry_failed(&mut self) {
        self.entries
            .retain(|entry| !matches!(entry.result, Some(Err(_))));
    }

    pub fn begin_draw(&mut self, cx: &mut App) {
        self.trim(cx);
        self.draw += 1;
    }

    pub fn cached(&self, source: &T::Key) -> Option<T> {
        self.entries
            .iter()
            .find(|entry| entry.source == *source)?
            .result
            .as_ref()?
            .as_ref()
            .ok()
            .cloned()
    }

    pub fn get(
        &mut self,
        source: T::Key,
        row: &str,
        cx: &mut Context<Self>,
    ) -> Option<Result<T, ImageCacheError>> {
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
        if self.entries.len() >= MAX_PREVIEWS
            && self
                .entries
                .front()
                .is_some_and(|entry| entry.last_draw == self.draw)
        {
            return Some(Err(over_limit()));
        }
        let key = source.clone();
        let task = desktop_ui::run(
            cx,
            load::<T>(key.clone(), self.client.clone()),
            move |cache, result, cx| {
                let Some(entry) = cache.entries.iter_mut().find(|entry| entry.source == key) else {
                    return;
                };
                let waiting = std::mem::take(&mut entry.waiting);
                entry.result = Some(result.map_err(Into::into));
                cache.bytes = cache.bytes.saturating_add(entry.cost());
                cache.trim(cx);
                if cache.bytes > CACHE_BYTES
                    && let Some(entry) = cache.entries.iter_mut().find(|entry| entry.source == key)
                {
                    cache.bytes = cache.bytes.saturating_sub(entry.cost());
                    entry.result = Some(Err(over_limit()));
                }
                cx.emit(LoadedRows(waiting));
            },
        );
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

fn evict<T: Preview>(
    entries: &mut VecDeque<Entry<T>>,
    draw: u64,
    bytes: &mut usize,
) -> Option<Entry<T>> {
    if (entries.len() <= MAX_PREVIEWS && *bytes <= CACHE_BYTES)
        || entries.front()?.last_draw == draw
    {
        return None;
    }
    let entry = entries.pop_front()?;
    *bytes = bytes.saturating_sub(entry.cost());
    Some(entry)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retries_back_off_and_stop_for_refusals_or_invalid_media() {
        let failure = |status| {
            anyhow::Error::from(ServerError {
                status,
                message: String::new(),
            })
        };
        let unavailable = failure(reqwest::StatusCode::SERVICE_UNAVAILABLE);
        let attempts = (0..4)
            .map(|attempt| retry_delay(&unavailable, attempt).map(|delay| delay.as_secs()))
            .collect::<Vec<_>>();
        assert_eq!(attempts, [Some(1), Some(2), Some(4), None]);
        for status in [
            reqwest::StatusCode::NOT_FOUND,
            reqwest::StatusCode::UNPROCESSABLE_ENTITY,
        ] {
            assert!(retry_delay(&failure(status), 0).is_none());
        }
        assert!(retry_delay(&anyhow::anyhow!("Invalid SVG"), 0).is_none());
    }

    #[test]
    fn a_large_table_cannot_evict_its_own_pending_previews() {
        let mut entries = (0..MAX_PREVIEWS + 2)
            .map(|n| Entry::<Arc<RenderImage>> {
                source: Thumbnail::Media(Source::File(n.to_string()), String::new()),
                result: None,
                last_draw: 1,
                waiting: HashSet::new(),
                _task: Task::ready(()),
            })
            .collect::<VecDeque<_>>();
        let mut bytes = 0;
        assert!(evict(&mut entries, 1, &mut bytes).is_none());
        entries[2].last_draw = 2;
        for id in ["0", "1"] {
            assert!(
                evict(&mut entries, 2, &mut bytes).unwrap().source
                    == Thumbnail::Media(Source::File(id.into()), String::new())
            );
        }
        assert!(evict(&mut entries, 2, &mut bytes).is_none());
        bytes = CACHE_BYTES + 1;
        assert!(evict(&mut entries, 2, &mut bytes).is_none());
        assert!(evict(&mut entries, 3, &mut bytes).is_some());
    }
}
