use crate::{
    TranscriptPane,
    bot_thread::{Details, Page, contract::Mascot},
};
use anyhow::Result;
use desktop_core::{Client, checked};
use desktop_media::preview;
use desktop_ui::{icon, row, run};
use gpui::{App, Context, Div, RenderImage, Task, img, prelude::*, px, rgb};
use gpui_component::ActiveTheme;
use gpui_kit_assets::IconName;
use std::{collections::HashMap, sync::Arc};

#[derive(Default)]
pub(super) struct Portraits {
    images: HashMap<String, Arc<RenderImage>>,
    pending: Vec<Task<()>>,
}

impl Portraits {
    pub fn load(thread: &Arc<Details>, client: &Client, cx: &mut Context<TranscriptPane>) -> Self {
        let mut portraits = Self::default();
        if thread.peer.voice() {
            return portraits;
        }
        for bot in std::iter::once(&thread.bot).chain(thread.peer_bot.iter()) {
            let Some(mascot) = bot.mascot.clone() else {
                continue;
            };
            let id = bot.id.clone();
            let details = thread.clone();
            portraits.pending.push(run(
                cx,
                load(client.clone(), mascot),
                move |pane, result, _| {
                    if let Ok(image) = result
                        && let Page::Reader(Some(header)) = &mut pane.bot_thread
                        && Arc::ptr_eq(&header.details, &details)
                    {
                        header.portraits.images.insert(id, image);
                    }
                },
            ));
        }
        portraits
    }

    pub fn release(&mut self, cx: &mut App) {
        for (_, image) in self.images.drain() {
            cx.drop_image(image, None);
        }
    }

    pub fn avatar(&self, id: &str, harness: Option<&str>, size: f32, cx: &App) -> Div {
        let slot = row()
            .relative()
            .size(px(size))
            .flex_none()
            .justify_center()
            .rounded_full()
            .overflow_hidden();
        if let Some(image) = self.images.get(id) {
            return slot.bg(rgb(0xebebeb)).child(
                img(image.clone())
                    .absolute()
                    .top(px(-size * 0.04))
                    .left(px(-size * 0.16))
                    .size(px(size * 1.32)),
            );
        }
        let glyph = match harness {
            Some(id) => desktop_icons::harness(id, size * 0.42),
            None => icon(IconName::MessagesSquare, size * 0.42),
        };
        slot.bg(cx.theme().foreground.opacity(0.08))
            .child(glyph.text_color(cx.theme().muted_foreground))
    }
}

async fn load(client: Client, mascot: Mascot) -> Result<Arc<RenderImage>> {
    let request = client
        .request(
            reqwest::Method::GET,
            "/v1/bot-mascots/image?framing=portrait",
        )?
        .query(&mascot);
    let data = preview::bytes(checked(request.send().await?).await?, 2 * 1024 * 1024).await?;
    tokio::task::spawn_blocking(move || preview::raster(&data)).await?
}
