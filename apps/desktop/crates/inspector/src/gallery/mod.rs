mod model;
mod view;

use crate::{InspectorEvent, paths, transfer};
use desktop_core::{Client, segment};
use desktop_ui::run;
use gpui::{prelude::*, *};
use model::{Item, Media, Metadata, Page};
use std::{collections::HashMap, sync::Arc};
use tokio::sync::Semaphore;

struct Preview {
    metadata: Metadata,
    image: Option<Arc<Image>>,
}

pub(super) struct Gallery {
    client: Client,
    workspace: String,
    media: bool,
    page: Page,
    loading: Option<Task<()>>,
    error: Option<String>,
    previews: HashMap<String, Preview>,
    requests: HashMap<String, Task<()>>,
    permits: Arc<Semaphore>,
    scroll: UniformListScrollHandle,
    width: f32,
    selected: Option<Media>,
    original: Option<Arc<Image>>,
    full: Option<Task<()>>,
    focus: FocusHandle,
}

impl EventEmitter<InspectorEvent> for Gallery {}

impl Gallery {
    pub fn new(client: Client, workspace: String, media: bool, cx: &mut Context<Self>) -> Self {
        let mut gallery = Self {
            client,
            workspace,
            media,
            page: Page::empty(),
            loading: None,
            error: None,
            previews: HashMap::new(),
            requests: HashMap::new(),
            permits: Arc::new(Semaphore::new(4)),
            scroll: UniformListScrollHandle::new(),
            width: 280.,
            selected: None,
            original: None,
            full: None,
            focus: cx.focus_handle(),
        };
        gallery.refresh(cx);
        gallery
    }

    pub fn refresh(&mut self, cx: &mut Context<Self>) {
        self.load(true, cx);
    }

    fn load(&mut self, refresh: bool, cx: &mut Context<Self>) {
        if self.loading.is_some() || self.workspace.is_empty() {
            return;
        }
        let mut url = paths::workspace(
            &self.workspace,
            if self.media {
                "media?limit=60"
            } else {
                "links?limit=100"
            },
        );
        if !refresh {
            let Some(cursor) = &self.page.next_before else {
                return;
            };
            url.push_str(&format!("&before={}", segment(cursor)));
        }
        let client = self.client.clone();
        self.error = None;
        self.loading = Some(run(
            cx,
            async move { client.get::<Page>(&url).await },
            move |this, result, _| {
                this.loading = None;
                match result {
                    Ok(page) => this.page.merge(page, refresh),
                    Err(err) => this.error = Some(err.to_string()),
                }
            },
        ));
    }

    fn prepare(&mut self, range: std::ops::Range<usize>, cx: &mut Context<Self>) {
        if self.previews.len() + self.requests.len() > 120 {
            let keep = range.start.saturating_sub(18)..(range.end + 18).min(self.page.items.len());
            let visible: std::collections::HashSet<_> =
                self.page.items[keep].iter().map(Item::key).collect();
            self.previews
                .retain(|key, _| visible.contains(key.as_str()));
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
        if range.end == self.page.items.len() && self.error.is_none() {
            self.load(false, cx);
        }
    }

    fn show(&mut self, media: Option<Media>, window: &mut Window, cx: &mut Context<Self>) {
        self.original = None;
        self.full = None;
        self.selected = media;
        self.focus.focus(window, cx);
        if let Some(item) = &self.selected
            && !item.video()
        {
            let client = self.client.clone();
            let path = item.url();
            self.full = Some(run(
                cx,
                async move { transfer::image(&client, &path, 24 * 1024 * 1024).await },
                |this, result, _| {
                    this.original = result.ok();
                    this.full = None;
                },
            ));
        }
        cx.notify();
    }

    fn advance(&mut self, forward: bool, window: &mut Window, cx: &mut Context<Self>) {
        let Some(selected) = &self.selected else {
            return;
        };
        let Some(index) = self
            .page
            .items
            .iter()
            .position(|i| i.key() == selected.attachment.file_id)
        else {
            return;
        };
        let next = if forward {
            index + 1
        } else {
            index.saturating_sub(1)
        };
        if let Some(Item::Media(media)) = self.page.items.get(next) {
            self.show(Some(media.clone()), window, cx);
            if next + 1 >= self.page.items.len() {
                self.load(false, cx);
            }
        }
    }
}

async fn thumbnail(client: &Client, item: Item) -> anyhow::Result<Preview> {
    let (metadata, path) = match item {
        Item::Media(media) => (Metadata::default(), format!("{}?preview=1", media.url())),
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
    let image = transfer::image(client, &path, 4 * 1024 * 1024).await.ok();
    Ok(Preview { metadata, image })
}
