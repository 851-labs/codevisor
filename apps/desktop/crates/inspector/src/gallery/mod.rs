mod model;
mod view;

use crate::{
    InspectorEvent, paths,
    preview::{self, Kind, Request, Viewer},
    transfer,
};
use desktop_core::{Client, segment};
use desktop_ui::run;
use gpui::{prelude::*, *};
use model::{Item, Media, Metadata, Page};
use std::{collections::HashMap, sync::Arc};
use tokio::sync::Semaphore;

struct Preview {
    metadata: Metadata,
    image: Option<Arc<RenderImage>>,
}

struct Selection {
    item: Media,
    viewer: Entity<Viewer>,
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
    selected: Option<Selection>,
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
        if range.end == self.page.items.len() && self.error.is_none() {
            self.load(false, cx);
        }
    }

    fn show(&mut self, media: Option<Media>, window: &mut Window, cx: &mut Context<Self>) {
        self.selected = media.map(|item| {
            let file = &item.attachment;
            let name = preview::typed_name(&file.name, &file.mime_type);
            let kind = Kind::media(&name).unwrap_or(Kind::Image);
            let request = Request {
                name,
                url: item.url(),
                kind,
                size: Some(file.size_bytes),
                svg: None,
            };
            let poster = self
                .previews
                .get(&file.file_id)
                .and_then(|p| p.image.clone());
            let viewer = cx.new(|cx| {
                Viewer::new(self.client.clone(), request, window, cx).with_poster(poster)
            });
            Selection { item, viewer }
        });
        if let Some(selection) = &self.selected {
            selection
                .viewer
                .update(cx, |viewer, cx| viewer.focus(window, cx));
        } else {
            self.focus.focus(window, cx);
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
            .position(|i| i.key() == selected.item.attachment.file_id)
        else {
            return;
        };
        let Some(next) = index.checked_add_signed(if forward { 1 } else { -1 }) else {
            return;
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
