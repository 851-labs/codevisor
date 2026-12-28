mod clip;
mod figure;
mod pacing;
mod request;
#[cfg(test)]
mod tests;
use crate::{conversation::Motion, mascot::Mascot};
use clip::Clip;
use desktop_core::Client;
use desktop_ui::run;
use figure::Figure;
use gpui::{App, AppContext, Context, Entity, IntoElement, RenderImage, RenderOnce, Task, Window};
use lru::LruCache;
use request::Download;
use std::{num::NonZeroUsize, sync::Arc};
use tokio::sync::Semaphore;

const DOWNLOAD_SLOTS: usize = 3;
static DECODE: Semaphore = Semaphore::const_new(3);

#[derive(Clone)]
pub(crate) struct Artwork(Entity<Cache>);

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
enum Pose {
    Portrait,
    Figure,
    Idle,
    Working,
    Waiting,
}

#[derive(Clone, Hash, Eq, PartialEq)]
struct Picture {
    mascot: Mascot,
    pose: Pose,
}

enum PortraitLoad {
    Settled,
    Pending,
    Start(Picture),
}

enum Entry {
    Loading { _request: Task<()> },
    Ready(Asset),
    Unavailable,
}

#[derive(Clone)]
enum Asset {
    Still(Arc<RenderImage>),
    Loop(Entity<Clip>),
}

#[derive(IntoElement)]
pub(crate) struct LiveFigure {
    artwork: Artwork,
    mascot: Mascot,
    still: Arc<RenderImage>,
    motion: Motion,
}

struct Cache {
    client: Client,
    images: LruCache<Picture, Entry>,
    permits: Arc<Semaphore>,
}

impl Artwork {
    pub fn new<T: 'static>(client: Client, cx: &mut Context<T>) -> Self {
        let cache = cx.new(|cx: &mut Context<Cache>| {
            cx.on_release(|cache, cx| {
                while let Some((_, image)) = cache.images.pop_lru() {
                    image.release(cx);
                }
            })
            .detach();
            Cache::new(client)
        });
        Self(cache).watch(cx)
    }

    pub fn watch<T: 'static>(&self, cx: &mut Context<T>) -> Self {
        cx.observe(&self.0, |_, _, cx| cx.notify()).detach();
        self.clone()
    }

    pub fn portrait(&self, mascot: &Mascot, cx: &mut App) -> Option<Arc<RenderImage>> {
        self.still(mascot, Pose::Portrait, cx)
    }

    #[cfg(feature = "ui-frames")]
    pub(crate) fn frame_portrait_ready(
        &self,
        mascot: &Mascot,
        cx: &mut App,
    ) -> anyhow::Result<bool> {
        self.0.update(cx, |cache, cx| {
            let _ = cache.lookup(mascot, Pose::Portrait, cx);
            cache.frame_portrait_ready(mascot)
        })
    }

    pub fn cached_portrait(&self, mascot: &Mascot, cx: &App) -> Option<Arc<RenderImage>> {
        self.0.read(cx).cached_portrait(mascot)
    }

    pub fn load_local_portrait(&self, mascot: &Mascot, cx: &mut App) -> bool {
        self.0
            .update(cx, |cache, cx| match cache.local_portrait_load(mascot) {
                PortraitLoad::Settled => true,
                PortraitLoad::Pending => false,
                PortraitLoad::Start(picture) => {
                    cache.request(picture, cx);
                    false
                }
            })
    }

    fn still(&self, mascot: &Mascot, pose: Pose, cx: &mut App) -> Option<Arc<RenderImage>> {
        match self
            .0
            .update(cx, |cache, cx| cache.lookup(mascot, pose, cx))
        {
            Some(Asset::Still(image)) => Some(image),
            _ => None,
        }
    }

    pub fn figure(&self, mascot: &Mascot, motion: Motion, cx: &mut App) -> Option<LiveFigure> {
        Some(LiveFigure {
            artwork: self.clone(),
            mascot: mascot.clone(),
            still: self.still(mascot, Pose::Figure, cx)?,
            motion,
        })
    }
}

impl RenderOnce for LiveFigure {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        self.play(window, cx)
            .unwrap_or_else(|| Figure::new(self.still))
    }
}

impl LiveFigure {
    fn play(&self, window: &mut Window, cx: &mut App) -> Option<Figure> {
        if !window.is_window_active() || !window.is_visible() || cx.reduce_motion() {
            return None;
        }
        let cache = &self.artwork.0;
        let pose = pacing::current(cache.entity_id(), self.motion.into(), window, cx);
        if pose == Pose::Figure {
            return None;
        }
        let clip = cache.update(cx, |cache, cx| cache.lookup(&self.mascot, pose, cx));
        match clip {
            Some(Asset::Loop(clip)) => Clip::play(clip, window, cx),
            _ => None,
        }
    }
}

impl From<Motion> for Pose {
    fn from(motion: Motion) -> Self {
        match motion {
            Motion::Sleeping => Self::Figure,
            Motion::Watching | Motion::Idle => Self::Idle,
            Motion::Working | Motion::Calling => Self::Working,
            Motion::Waiting => Self::Waiting,
        }
    }
}

impl Picture {
    fn new(mascot: &Mascot, pose: Pose) -> Self {
        Self {
            mascot: mascot.clone(),
            pose,
        }
    }
}

impl Cache {
    fn new(client: Client) -> Self {
        Self {
            client,
            images: LruCache::new(NonZeroUsize::new(48).unwrap()),
            permits: Arc::new(Semaphore::new(DOWNLOAD_SLOTS)),
        }
    }

    #[cfg(feature = "ui-frames")]
    fn frame_portrait_ready(&self, mascot: &Mascot) -> anyhow::Result<bool> {
        match self.images.peek(&Picture::new(mascot, Pose::Portrait)) {
            Some(Entry::Ready(Asset::Still(_))) => Ok(true),
            Some(Entry::Loading { .. }) => Ok(false),
            _ => anyhow::bail!("The selected bot’s portrait could not be loaded."),
        }
    }

    fn cached_portrait(&self, mascot: &Mascot) -> Option<Arc<RenderImage>> {
        match self.images.peek(&Picture::new(mascot, Pose::Portrait)) {
            Some(Entry::Ready(Asset::Still(image))) => Some(image.clone()),
            _ => None,
        }
    }

    fn local_portrait_load(&mut self, mascot: &Mascot) -> PortraitLoad {
        let picture = Picture::new(mascot, Pose::Portrait);
        match self.images.get(&picture) {
            Some(Entry::Loading { .. }) => return PortraitLoad::Pending,
            Some(_) => return PortraitLoad::Settled,
            None => {}
        }

        if self.client.is_remote() {
            return PortraitLoad::Settled;
        }
        if self.at_capacity() {
            return PortraitLoad::Pending;
        }
        PortraitLoad::Start(picture)
    }

    fn at_capacity(&self) -> bool {
        let would_cancel_request = self.images.len() == self.images.cap().get()
            && matches!(self.images.peek_lru(), Some((_, Entry::Loading { .. })));
        let loading = self
            .images
            .iter()
            .filter(|(_, entry)| matches!(entry, Entry::Loading { .. }))
            .count();
        would_cancel_request || loading >= DOWNLOAD_SLOTS
    }

    fn lookup(&mut self, mascot: &Mascot, pose: Pose, cx: &mut Context<Self>) -> Option<Asset> {
        let picture = Picture::new(mascot, pose);
        match self.images.get(&picture) {
            Some(Entry::Ready(data)) => return Some(data.clone()),
            Some(_) => return None,
            None => {}
        }

        self.request(picture, cx);
        None
    }

    fn request(&mut self, picture: Picture, cx: &mut Context<Self>) {
        let client = self.client.clone();
        let permits = self.permits.clone();
        let key = picture.clone();
        let source = picture.clone();
        let request = run(
            cx,
            async move { source.load(client, permits).await },
            move |cache, result, cx| {
                if let Some(entry) = cache.images.peek_mut(&key) {
                    *entry = match result {
                        Ok(Download::Still(data)) => Entry::Ready(Asset::Still(data)),
                        Ok(Download::Loop(bytes)) => {
                            Entry::Ready(Asset::Loop(cx.new(|_| Clip::new(bytes))))
                        }
                        Err(_) => Entry::Unavailable,
                    };
                }
            },
        );

        if let Some((_, old)) = self
            .images
            .push(picture, Entry::Loading { _request: request })
        {
            old.release(cx);
        }
    }
}

impl Entry {
    fn release(self, cx: &mut App) {
        if let Self::Ready(Asset::Still(image)) = self {
            cx.drop_image(image, None);
        }
    }
}
