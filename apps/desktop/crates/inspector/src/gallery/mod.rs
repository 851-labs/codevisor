mod actions;
mod lightbox;
mod links;
mod model;
mod view;

use crate::{InspectorEvent, paths, preview};
use desktop_core::{Client, ServerError, segment};
use desktop_ui::run;
use gpui::{prelude::*, *};
use lightbox::Lightbox;
use model::{Item, Metadata, Page};
use std::{collections::HashMap, sync::Arc};
use tokio::sync::Semaphore;

struct Preview {
    metadata: Metadata,
    image: Option<Arc<RenderImage>>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct LightboxOpen(pub bool);

enum Load {
    Idle,
    Loading { _task: Task<()> },
    Failed { message: String, refresh: bool },
}

pub(super) struct Gallery {
    client: Client,
    workspace: String,
    media: bool,
    page: Page,
    load: Load,
    transfer_error: Option<String>,
    copying: Option<Task<()>>,
    can_open_in_tab: bool,
    previews: HashMap<String, Preview>,
    requests: HashMap<String, Task<()>>,
    permits: Arc<Semaphore>,
    scroll: UniformListScrollHandle,
    width: f32,
    lightbox: Option<Lightbox>,
    focus: FocusHandle,
}

impl EventEmitter<InspectorEvent> for Gallery {}
impl EventEmitter<LightboxOpen> for Gallery {}

impl Gallery {
    pub fn new(client: Client, workspace: String, media: bool, cx: &mut Context<Self>) -> Self {
        let mut gallery = Self {
            client,
            workspace,
            media,
            page: Page::empty(),
            load: Load::Idle,
            transfer_error: None,
            copying: None,
            can_open_in_tab: true,
            previews: HashMap::new(),
            requests: HashMap::new(),
            permits: Arc::new(Semaphore::new(4)),
            scroll: UniformListScrollHandle::new(),
            width: 280.,
            lightbox: None,
            focus: cx.focus_handle(),
        };
        cx.on_release(|this, cx| {
            for image in this.previews.values_mut().filter_map(|p| p.image.take()) {
                cx.drop_image(image, None);
            }
        })
        .detach();
        gallery.refresh(cx);
        gallery
    }

    pub fn refresh(&mut self, cx: &mut Context<Self>) {
        self.load(true, cx);
    }

    pub fn set_can_open_in_tab(&mut self, enabled: bool, cx: &mut Context<Self>) {
        if self.can_open_in_tab != enabled {
            self.can_open_in_tab = enabled;
            cx.notify();
        }
    }

    fn load(&mut self, refresh: bool, cx: &mut Context<Self>) {
        if matches!(self.load, Load::Loading { .. }) || self.workspace.is_empty() {
            return;
        }

        let before = match (refresh, &self.page.next_before) {
            (true, _) => String::new(),
            (false, Some(cursor)) => format!("&before={}", segment(cursor)),
            (false, None) => return,
        };
        let client = self.client.clone();
        let workspace = self.workspace.clone();
        let media = self.media;
        let task = run(
            cx,
            async move { fetch_page(&client, &workspace, media, &before).await },
            move |this, result, _| {
                this.load = match result {
                    Ok(page) => {
                        this.page.merge(page, refresh);
                        Load::Idle
                    }
                    Err(err) => Load::Failed {
                        message: err.to_string(),
                        refresh,
                    },
                };
            },
        );
        self.load = Load::Loading { _task: task };
    }

    fn prepare(&mut self, range: std::ops::Range<usize>, cx: &mut Context<Self>) {
        if self.previews.len() + self.requests.len() > 120 {
            let keep = range.start.saturating_sub(18)..(range.end + 18).min(self.page.items.len());
            let visible: std::collections::HashSet<_> =
                self.page.items[keep].iter().map(Item::key).collect();
            self.previews.retain(|key, preview| {
                let keep = visible.contains(key.as_str());
                if !keep && let Some(image) = preview.image.take() {
                    cx.drop_image(image, None);
                }
                keep
            });
            self.requests
                .retain(|key, _| visible.contains(key.as_str()));
        }
        for item in &self.page.items[range.clone()] {
            if self.previews.contains_key(item.key()) || self.requests.contains_key(item.key()) {
                continue;
            }
            let key = item.key().to_owned();
            let client = self.client.clone();
            let permits = self.permits.clone();
            let item = item.clone();
            let task = run(
                cx,
                async move {
                    let _permit = permits.acquire().await?;
                    thumbnail(&client, item).await
                },
                {
                    let key = key.clone();
                    move |this, result, _| {
                        this.requests.remove(&key);
                        this.previews.insert(
                            key,
                            result.unwrap_or_else(|_| Preview {
                                metadata: Metadata::default(),
                                image: None,
                            }),
                        );
                    }
                },
            );
            self.requests.insert(key, task);
        }
        if range.end == self.page.items.len() && matches!(self.load, Load::Idle) {
            self.load(false, cx);
        }
    }
}

async fn fetch_page(
    client: &Client,
    workspace: &str,
    media: bool,
    before: &str,
) -> anyhow::Result<Page> {
    let path = |resource: &str| paths::workspace(workspace, &format!("{resource}{before}"));
    if !media {
        return client.get(&path("links?limit=100")).await;
    }
    let result = client.get(&path("media?limit=60")).await;
    if let Err(error) = &result
        && error
            .downcast_ref::<ServerError>()
            .is_some_and(|e| e.status == reqwest::StatusCode::NOT_FOUND)
    {
        return client.get(&path("photos?limit=60")).await;
    }
    result
}

async fn thumbnail(client: &Client, item: Item) -> anyhow::Result<Preview> {
    let (metadata, path) = match item {
        Item::Media(media) => (Metadata::default(), preview::poster_url(&media.url())),
        Item::Link(link) => {
            let url = segment(&link.url);
            let metadata: Metadata = client.get(&format!("/v1/link-previews?url={url}")).await?;
            if metadata.image.is_none() {
                return Ok(Preview {
                    metadata,
                    image: None,
                });
            }
            (metadata, format!("/v1/link-previews/image?url={url}"))
        }
    };
    let image = preview::thumbnail(client, &path, 320).await.ok();
    Ok(Preview { metadata, image })
}
