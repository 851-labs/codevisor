use super::model::{Media, duration};
use super::*;
use crate::widgets::*;
use desktop_ui::{Spinner, column, icon, muted, row, system_icon};
use gpui_component::{ActiveTheme, tooltip::Tooltip};
use gpui_kit_assets::IconName as I;
use std::sync::LazyLock;

static DIGITS: LazyLock<FontFeatures> =
    LazyLock::new(|| FontFeatures(vec![("tnum".into(), 1)].into()));

impl Gallery {
    fn tile(&self, media: &Media, size: f32, cx: &Context<Self>) -> AnyElement {
        let thumb = self
            .previews
            .get(&media.attachment.file_id)
            .and_then(|p| p.image.clone());
        let title = media.attachment.name.clone();
        let label = if media.video() {
            format!("Video {title}")
        } else {
            title.clone()
        };
        let tile = row()
            .id(format!("media-{}", media.attachment.file_id))
            .role(Role::Button)
            .aria_label(label)
            .focusable()
            .tab_stop(true)
            .size(px(size))
            .justify_center()
            .relative()
            .bg(cx.theme().foreground.opacity(0.07))
            .rounded(px(6.))
            .overflow_hidden()
            .cursor_pointer()
            .hover(|s| s.opacity(0.8))
            .focus_visible(|s| s.border_2().border_color(cx.theme().ring))
            .when(thumb.is_none(), |s| {
                s.child(icon(if media.video() { I::Video } else { I::Image }, 20.))
            })
            .when_some(thumb, |s, image| {
                s.child(img(image).size_full().object_fit(ObjectFit::Cover))
            })
            .when(media.video(), |s| {
                s.child(
                    row()
                        .absolute()
                        .size(px(24.))
                        .rounded_full()
                        .justify_center()
                        .bg(black().opacity(0.6))
                        .border_1()
                        .border_color(white().opacity(0.3))
                        .text_color(white())
                        .child(icon(I::Play, 11.)),
                )
                .when_some(media.duration_seconds, |s, time| {
                    s.child(
                        div()
                            .absolute()
                            .right(px(4.))
                            .bottom(px(4.))
                            .px(px(4.))
                            .py(px(1.))
                            .rounded_full()
                            .bg(black().opacity(0.6))
                            .text_color(white())
                            .text_size(px(10.))
                            .line_height(px(12.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .font_features(DIGITS.clone())
                            .child(duration(time)),
                    )
                })
            })
            .tooltip(move |win, cx| Tooltip::new(title.clone()).build(win, cx));
        self.tile_actions(tile, media, cx)
    }

    fn list(&self, cx: &Context<Self>) -> AnyElement {
        let cols = if self.media {
            ((self.width + 4.) / 76.).floor().max(1.) as usize
        } else {
            1
        };
        let size = ((self.width + 4.) / cols as f32 - 4.).floor().max(1.);
        let count = self.page.items.len().div_ceil(cols);
        let weak = cx.weak_entity();
        column()
            .flex_1()
            .min_h_0()
            .w_full()
            .p(px(10.))
            .child(
                uniform_list(
                    "gallery-list",
                    count,
                    cx.processor(move |this, range: std::ops::Range<usize>, _, cx| {
                        let total = this.page.items.len();
                        let visible =
                            (range.start * cols).min(total)..(range.end * cols).min(total);
                        this.prepare(visible, cx);
                        range
                            .map(|r| {
                                let start = r * cols;
                                row()
                                    .gap(px(4.))
                                    .w_full()
                                    .h(px(if this.media { size + 4. } else { 88. }))
                                    .children((start..(start + cols).min(total)).map(|ix| {
                                        match &this.page.items[ix] {
                                            Item::Media(m) => this.tile(m, size, cx),
                                            Item::Link(link) => this.link(link, cx),
                                        }
                                    }))
                            })
                            .collect::<Vec<_>>()
                    }),
                )
                .track_scroll(&self.scroll)
                .size_full(),
            )
            .on_children_prepainted(move |bounds, win, cx| {
                let Some(width) = bounds.first().map(|b| b.size.width.as_f32()) else {
                    return;
                };
                if width > 0.
                    && weak
                        .read_with(cx, |this, _| (this.width - width).abs() >= 1.)
                        .unwrap_or(false)
                {
                    let weak = weak.clone();
                    win.on_next_frame(move |_, cx| {
                        let _ = weak.update(cx, |this, cx| {
                            this.width = width;
                            cx.notify();
                        });
                    });
                }
            })
            .into_any_element()
    }
}

impl Render for Gallery {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let mut view = column()
            .id("gallery")
            .size_full()
            .min_h_0()
            .track_focus(&self.focus);
        if self.page.items.is_empty() {
            view = view.child(self.placeholder(cx));
        } else {
            view = view.child(self.list(cx));
            if let Load::Failed { message, refresh } = &self.load {
                view = view.child(
                    row()
                        .gap(px(6.))
                        .px(px(10.))
                        .py(px(6.))
                        .child(
                            muted(message.clone(), cx)
                                .flex_1()
                                .text_size(px(11.))
                                .line_clamp(2),
                        )
                        .child(retry(*refresh, cx)),
                );
            }
        }
        if let Some(overlay) = self.overlay(window, cx) {
            view.child(overlay)
        } else {
            view.children(self.transfer_notice(cx))
        }
    }
}

impl Gallery {
    fn placeholder(&self, cx: &Context<Self>) -> Div {
        match &self.load {
            Load::Loading { .. } => row()
                .flex_1()
                .w_full()
                .justify_center()
                .child(Spinner::new()),
            Load::Failed { message, refresh } => {
                hint("Couldn’t Load", message.clone(), I::TriangleAlert, cx)
                    .child(retry(*refresh, cx))
            }
            Load::Idle if self.media => empty_state(
                "No Media",
                "Images and videos shared or captured in this workspace's chats appear here.",
                system_icon("photo.on.rectangle", I::Images, 48).points(37),
                cx,
            ),
            Load::Idle => empty_state(
                "No Links",
                "Links mentioned in this workspace's chats appear here.",
                system_icon("link", I::Link, 48).points(37),
                cx,
            ),
        }
    }
}

fn retry(refresh: bool, cx: &Context<Gallery>) -> Stateful<Div> {
    button("retry", "Try Again", true, cx)
        .focusable()
        .tab_stop(true)
        .on_click(cx.listener(move |gallery, _, _, cx| {
            gallery.load(refresh, cx);
            cx.notify();
        }))
}
