mod portraits;

use super::{Back, Details, Page};
use crate::{
    TranscriptPane,
    bot_history::{Author, Layout},
};
use chrono::{DateTime, Local, NaiveDate};
use desktop_core::Client;
use desktop_ui::{column, muted, row};
use gpui::{AnyElement, App, Context, Div, FontWeight, div, prelude::*, px};
use gpui_component::{
    ActiveTheme, Sizable,
    button::{Button, ButtonVariants},
};
use gpui_kit_assets::IconName;
use portraits::Portraits;
use std::sync::Arc;

const HEADER_HEIGHT: f32 = 74.;
const TOOLBAR_HEIGHT: f32 = 52.;
const GROUP_SIZE: f32 = 44.;
const AVATAR: f32 = 28.;
const SPACING: f32 = 6.;

pub(crate) struct Header {
    pub(super) details: Arc<Details>,
    portraits: Portraits,
}

impl Header {
    pub(super) fn install(
        header: &mut Option<Box<Self>>,
        details: Arc<Details>,
        client: &Client,
        cx: &mut Context<TranscriptPane>,
    ) {
        if header
            .as_ref()
            .is_some_and(|current| current.details == details)
        {
            return;
        }
        if let Some(mut old) = header.take() {
            old.portraits.release(cx);
        } else {
            cx.on_release(|pane, cx| {
                if let Page::Reader {
                    header: Some(header),
                    ..
                } = &mut pane.bot_thread
                {
                    header.portraits.release(cx);
                }
            })
            .detach();
        }
        let portraits = Portraits::load(&details, client, cx);
        *header = Some(Box::new(Self { details, portraits }));
    }

    fn group(&self, cx: &App) -> Div {
        let peer = &self.details.peer;
        let id = peer.bot_id.as_deref().unwrap_or(&peer.agent_id);
        let avatar = self
            .portraits
            .avatar(&self.details.bot.id, None, GROUP_SIZE * 0.56, cx);
        let other = self
            .portraits
            .avatar(id, peer.harness_id.as_deref(), GROUP_SIZE * 0.38, cx);
        div()
            .relative()
            .size(px(GROUP_SIZE))
            .flex_none()
            .rounded_full()
            .bg(cx.theme().muted)
            .shadow_sm()
            .child(
                avatar
                    .absolute()
                    .top(px(GROUP_SIZE * 0.11))
                    .left(px(GROUP_SIZE * 0.11)),
            )
            .child(
                other
                    .absolute()
                    .bottom(px(GROUP_SIZE * 0.1))
                    .right(px(GROUP_SIZE * 0.1)),
            )
    }

    fn title(&self) -> String {
        if self.details.peer.voice() {
            return "Voice chat".into();
        }
        let mut name = self.details.peer.name.as_str();
        if name.is_empty() {
            name = "Agent";
        }
        format!("{} & {name}", self.details.bot.name)
    }
}

impl Page {
    #[cfg(feature = "ui-frames")]
    pub(crate) fn frame_header_ready(
        &self,
        id: &str,
        bot: &str,
        session: &str,
        server: &str,
    ) -> anyhow::Result<bool> {
        let Self::Reader { header, .. } = self else {
            anyhow::bail!("Expected the requested bot thread reader.");
        };
        let Some(header) = header else {
            return Ok(false);
        };
        let details = &header.details;
        anyhow::ensure!(
            details.id == id
                && details.bot.id == bot
                && details.bot.session_id == session
                && details.bot.server_id == server,
            "The requested thread no longer belongs to the selected worktree bot."
        );
        header.portraits.frame_ready()
    }

    pub(crate) fn header(&self, cx: &mut Context<TranscriptPane>) -> Option<Div> {
        let Self::Reader {
            header,
            in_toolbar: false,
        } = self
        else {
            return None;
        };
        let header = header.as_deref();
        let (heading, height) = heading(header, cx);
        let back_label = header.map_or_else(
            || "Back to conversation".to_owned(),
            |header| format!("Back to your conversation with {}", header.details.bot.name),
        );
        let back = Button::new("bot-thread-back")
            .ghost()
            .small()
            .rounded_full()
            .size(px(30.))
            .icon(IconName::ChevronLeft)
            .accessibility_label(back_label.clone())
            .tooltip(back_label)
            .on_click(cx.listener(|_, _, _, cx| {
                cx.stop_propagation();
                cx.emit(Back);
            }));
        Some(
            row()
                .relative()
                .w_full()
                .min_w_0()
                .flex_none()
                .h(px(height))
                .px(px(48.))
                .justify_center()
                .child(heading)
                .child(div().absolute().top(px(11.)).left(px(12.)).child(back)),
        )
    }

    fn author(&self, author: &Author, cx: &App) -> Option<Div> {
        let Self::Reader {
            header: Some(header),
            ..
        } = self
        else {
            return None;
        };
        Some(
            header
                .portraits
                .avatar(&author.id, author.harness_id.as_deref(), AVATAR, cx),
        )
    }

    pub(crate) fn bubble(
        &self,
        body: AnyElement,
        layout: Layout<'_>,
        user: bool,
        cx: &App,
    ) -> AnyElement {
        let body = if user {
            body
        } else {
            row()
                .w_full()
                .items_end()
                .min_w_0()
                .pr(px(40.))
                .gap(px(SPACING))
                .when_some(layout.author, |line, author| {
                    line.child(
                        div()
                            .size(px(AVATAR))
                            .flex_none()
                            .when(layout.tail, |slot| slot.children(self.author(author, cx))),
                    )
                })
                .child(body)
                .into_any_element()
        };
        column()
            .w_full()
            .min_w_0()
            .when_some(layout.timestamp, |stack, time| {
                let text = timestamp(time.with_timezone(&Local), Local::now().date_naive());
                stack.child(
                    row()
                        .w_full()
                        .justify_center()
                        .pt(px(8.))
                        .pb(px(5.))
                        .text_size(px(11.))
                        .font_weight(FontWeight::MEDIUM)
                        .text_color(cx.theme().muted_foreground.opacity(0.76))
                        .child(text),
                )
            })
            .when_some(layout.name, |stack, name| {
                stack.child(
                    muted(name.to_owned(), cx)
                        .pt(px(6.))
                        .pb(px(2.))
                        .pl(px(AVATAR + SPACING + 12.))
                        .min_w_0()
                        .truncate()
                        .text_size(px(11.)),
                )
            })
            .child(body)
            .into_any_element()
    }
}

fn timestamp(time: DateTime<Local>, today: NaiveDate) -> String {
    let date = time.date_naive();
    let format = if date == today {
        "Today %-I:%M %p"
    } else if Some(date) == today.pred_opt() {
        "Yesterday %-I:%M %p"
    } else {
        "%b %-d, %Y %-I:%M %p"
    };
    time.format(format).to_string()
}

fn heading(header: Option<&Header>, cx: &App) -> (Div, f32) {
    let group = header.filter(|header| !header.details.peer.voice());
    let title = header.map_or_else(|| "Thread".into(), Header::title);
    let label = if group.is_some() {
        format!("Thread between {title}")
    } else {
        title.clone()
    };

    let height = if group.is_some() {
        HEADER_HEIGHT
    } else {
        TOOLBAR_HEIGHT
    };
    let heading = column()
        .min_w_0()
        .max_w_full()
        .items_center()
        .h(px(height))
        .pt(px(if group.is_some() { 4. } else { 13. }))
        .when_some(group, |stack, header| stack.child(header.group(cx)))
        .child(
            desktop_ui::material::conversation_name(title, cx)
                .id("bot-thread-title")
                .aria_label(label)
                .when(group.is_some(), |pill| pill.mt(px(-4.))),
        );
    (heading, height)
}

impl TranscriptPane {
    pub fn present_thread_header(&self, external: bool, cx: &mut App) -> Option<(Div, f32)> {
        self.bot_thread.viewer()?.update(cx, |viewer, cx| {
            let Page::Reader { header, in_toolbar } = &mut viewer.bot_thread else {
                return None;
            };
            if *in_toolbar != external {
                *in_toolbar = external;
                cx.notify();
            }
            external.then(|| heading(header.as_deref(), cx))
        })
    }
}
