use crate::{conversation::Motion, mascot::Mascot};
use anyhow::{Result, ensure};
use desktop_core::{Client, checked};
use desktop_ui::run;
use gpui::{App, AppContext, Context, Entity, Image, ImageFormat, RenderImage, Task};
use lru::LruCache;
use reqwest::Method;
use std::{num::NonZeroUsize, sync::Arc};
use tokio::sync::Semaphore;

#[derive(Clone)]
pub(crate) struct Artwork(Entity<Cache>);

#[derive(Clone, Copy, Eq, Hash, PartialEq)]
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

enum Entry {
    Loading { _request: Task<()> },
    Ready(Arc<RenderImage>),
    Unavailable,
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
            Cache {
                client,
                images: LruCache::new(NonZeroUsize::new(48).unwrap()),
                permits: Arc::new(Semaphore::new(3)),
            }
        });
        Self(cache).watch(cx)
    }

    pub fn watch<T: 'static>(&self, cx: &mut Context<T>) -> Self {
        cx.observe(&self.0, |_, _, cx| cx.notify()).detach();
        self.clone()
    }

    pub fn portrait(&self, mascot: &Mascot, cx: &mut App) -> Option<Arc<RenderImage>> {
        self.0
            .update(cx, |cache, cx| cache.lookup(mascot, Pose::Portrait, cx))
    }

    pub fn figure(
        &self,
        mascot: &Mascot,
        motion: Motion,
        cx: &mut App,
    ) -> Option<Arc<RenderImage>> {
        let pose = if cx.reduce_motion() {
            Pose::Figure
        } else {
            Pose::from(motion)
        };
        self.0.update(cx, |cache, cx| {
            // Stills are inexpensive, and keep the figure visible while a loop is rendered.
            let still = cache.lookup(mascot, Pose::Figure, cx);
            if pose == Pose::Figure {
                still
            } else {
                cache.lookup(mascot, pose, cx).or(still)
            }
        })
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

impl Cache {
    fn lookup(
        &mut self,
        mascot: &Mascot,
        pose: Pose,
        cx: &mut Context<Self>,
    ) -> Option<Arc<RenderImage>> {
        let picture = Picture {
            mascot: mascot.clone(),
            pose,
        };
        match self.images.get(&picture) {
            Some(Entry::Ready(data)) => return Some(data.clone()),
            Some(_) => return None,
            None => {}
        }

        let client = self.client.clone();
        let permits = self.permits.clone();
        let renderer = cx.svg_renderer();
        let key = picture.clone();
        let source = picture.clone();
        let request = run(
            cx,
            async move {
                let _permit = permits.acquire().await?;
                let image = source.load(&client).await?;
                tokio::task::spawn_blocking(move || image.to_image_data(renderer)).await?
            },
            move |cache, result, _| {
                if let Some(entry) = cache.images.peek_mut(&key) {
                    *entry = match result {
                        Ok(data) => Entry::Ready(data),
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
        None
    }
}

impl Entry {
    fn release(self, cx: &mut App) {
        if let Self::Ready(image) = self {
            cx.drop_image(image, None);
        }
    }
}

impl Picture {
    async fn load(&self, client: &Client) -> Result<Image> {
        let (path, format) = match self.pose {
            Pose::Portrait => ("/v1/bot-mascots/image?framing=portrait", ImageFormat::Png),
            Pose::Figure => ("/v1/bot-mascots/image?framing=figure", ImageFormat::Png),
            Pose::Idle => ("/v1/bot-mascots/animation?loop=idle", ImageFormat::Webp),
            Pose::Working => ("/v1/bot-mascots/animation?loop=working", ImageFormat::Webp),
            Pose::Waiting => ("/v1/bot-mascots/animation?loop=waiting", ImageFormat::Webp),
        };
        let request = client.request(Method::GET, path)?.query(&self.mascot);
        let response = checked(request.send().await?).await?;
        let bytes = response.bytes().await?;
        ensure!(!bytes.is_empty(), "Empty mascot image");
        Ok(Image::from_bytes(format, bytes.to_vec()))
    }
}
