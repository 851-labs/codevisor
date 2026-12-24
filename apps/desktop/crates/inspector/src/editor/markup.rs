use super::{Source, links};
use crate::{InspectorEvent, location::Location, paths, preview};
use desktop_core::Client;
use desktop_ui::{column, muted, row};
use gpui::{prelude::*, *};
use gpui_component::{
    clipboard::Clipboard,
    text::{TextView, TextViewStyle},
};
use std::{collections::HashMap, sync::Arc};
use tokio::sync::Semaphore;

const MAX_IMAGES: usize = 128;
const IMAGE_BUDGET: usize = 64 * 1024 * 1024;

type Picture = Result<Arc<RenderImage>, ImageCacheError>;

enum Entry {
    Pending { _task: Task<()> },
    Loaded(Picture),
}

pub(super) struct Markup {
    source: WeakEntity<Source>,
    client: Client,
    location: Location,
    text: SharedString,
    html: bool,
    scroll: ScrollHandle,
    images: HashMap<String, Entry>,
    permits: Arc<Semaphore>,
    remaining: usize,
}

impl Markup {
    pub fn new(source: &Source, cx: &mut Context<Source>) -> Entity<Self> {
        let owner = cx.weak_entity();
        let text = source.editor.read(cx).value();
        let html = matches!(
            paths::extension(source.location.name()).as_str(),
            "html" | "htm"
        );
        let body = links::markdown_body(&text);
        let text = if html || body.len() == text.len() {
            text
        } else {
            body.to_owned().into()
        };
        cx.new(|cx: &mut Context<Self>| {
            cx.on_release(|view, cx| {
                for entry in view.images.drain().map(|(_, entry)| entry) {
                    if let Entry::Loaded(Ok(image)) = entry {
                        cx.drop_image(image, None);
                    }
                }
            })
            .detach();
            Self {
                source: owner,
                client: source.client.clone(),
                location: source.location.clone(),
                text,
                html,
                scroll: source.markup_scroll.clone(),
                images: HashMap::new(),
                permits: Arc::new(Semaphore::new(3)),
                remaining: IMAGE_BUDGET,
            }
        })
    }

    fn image(&mut self, target: &str, cx: &mut Context<Self>) -> Option<Picture> {
        if let Some(entry) = self.images.get(target) {
            return match entry {
                Entry::Pending { .. } => None,
                Entry::Loaded(result) => Some(result.clone()),
            };
        }
        let Some(file) =
            links::image(&self.location, target).filter(|file| file.available_on(&self.client))
        else {
            return Some(Err(ImageCacheError::Asset("Unsupported image".into())));
        };
        if self.images.len() >= MAX_IMAGES || self.remaining == 0 {
            return Some(Err(ImageCacheError::Asset("Image limit reached".into())));
        }
        let client = self.client.clone();
        let permits = self.permits.clone();
        let key = target.to_owned();
        let task = desktop_ui::run(
            cx,
            async move {
                let _permit = permits.acquire().await?;
                preview::inline(&client, &file.url(), file.name()).await
            },
            move |this, result, _| {
                let result = result.map_err(ImageCacheError::from).and_then(|image| {
                    let cost = image.as_bytes(0).map_or(0, <[u8]>::len);
                    this.remaining = this
                        .remaining
                        .checked_sub(cost)
                        .ok_or_else(|| ImageCacheError::Asset("Image limit reached".into()))?;
                    Ok(image)
                });
                this.images.insert(key, Entry::Loaded(result));
            },
        );
        self.images
            .insert(target.to_owned(), Entry::Pending { _task: task });
        None
    }
}

impl Render for Markup {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let view = if self.html {
            TextView::html("html", self.text.clone())
        } else {
            markdown(self.text.clone())
        };
        let images = cx.weak_entity();
        let owner = self.source.clone();
        let view = view
            .selectable(true)
            .image_source(move |uri| {
                let images = images.clone();
                let target = uri.clone();
                ImageSource::Custom(Arc::new(move |_, cx| {
                    images
                        .update(cx, |view, cx| view.image(target.as_ref(), cx))
                        .ok()
                        .flatten()
                }))
            })
            .on_link_click(move |href, _, _, cx| {
                let _ = owner.update(cx, |source, cx| {
                    if href.starts_with(desktop_media::attachment::ORIGIN)
                        && source.client.is_runner()
                    {
                        return;
                    }
                    if let Some(route) = links::route(&source.location, href) {
                        cx.emit(route);
                    } else if paths::web_url(href) {
                        cx.emit(InspectorEvent::OpenUrl(href.to_string()));
                    }
                });
            });
        div()
            .id("markup")
            .size_full()
            .track_scroll(&self.scroll)
            .overflow_y_scroll()
            .child(
                column()
                    .w_full()
                    .items_center()
                    .p(px(28.))
                    .child(div().w_full().max_w(px(860.)).child(view)),
            )
    }
}

fn markdown(text: SharedString) -> TextView {
    let mut code = StyleRefinement::default()
        .whitespace_nowrap()
        .rounded(px(8.))
        .pt(px(36.))
        .px(px(10.))
        .pb(px(10.));
    code.overflow.x = Some(Overflow::Scroll);
    let mut table = StyleRefinement::default();
    table.overflow.x = Some(Overflow::Scroll);
    TextView::markdown("markdown", text)
        .style(TextViewStyle::default().code_block(code).table(table))
        .code_block_actions(|block, _, cx| {
            let language = block.lang().filter(|lang| !lang.is_empty());
            row()
                .gap(px(6.))
                .child(
                    muted(language.as_deref().unwrap_or("code").to_uppercase(), cx)
                        .text_size(px(11.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .max_w(px(100.))
                        .truncate(),
                )
                .child(
                    Clipboard::new("copy-code")
                        .label("Copy")
                        .tooltip("Copy code")
                        .accessibility_label("Copy code")
                        .value(block.code())
                        .on_copied(|_, _, cx| crate::clipboard::invalidate(cx)),
                )
        })
}
