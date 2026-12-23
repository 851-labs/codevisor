use super::model::{Link, duration};
use super::*;
use crate::widgets::*;
use desktop_ui::{column, icon, muted, row};
use gpui_component::{ActiveTheme, tooltip::Tooltip};
use gpui_kit_assets::IconName as I;

impl Gallery {
    fn tile(&self, media: &Media, index: usize, size: f32, cx: &Context<Self>) -> AnyElement {
        let thumb = self
            .previews
            .get(&media.attachment.file_id)
            .and_then(|p| p.image.clone());
        let title = media.attachment.name.clone();
        let media = media.clone();
        row()
            .id(("media", index))
            .size(px(size))
            .justify_center()
            .relative()
            .bg(cx.theme().foreground.opacity(0.07))
            .rounded(px(6.))
            .overflow_hidden()
            .cursor_pointer()
            .hover(|s| s.opacity(0.8))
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
                        .inset_0()
                        .justify_center()
                        .text_color(white())
                        .child(icon(I::CirclePlay, 24.)),
                )
                .when_some(media.duration_seconds, |s, time| {
                    s.child(
                        div()
                            .absolute()
                            .right(px(3.))
                            .bottom(px(3.))
                            .px(px(3.))
                            .rounded(px(3.))
                            .bg(black().opacity(0.6))
                            .text_color(white())
                            .text_size(px(10.))
                            .child(duration(time)),
                    )
                })
            })
            .tooltip(move |win, cx| Tooltip::new(title.clone()).build(win, cx))
            .on_click(cx.listener(move |this, _, win, cx| this.show(Some(media.clone()), win, cx)))
            .into_any_element()
    }

    fn link(&self, link: &Link, index: usize, cx: &Context<Self>) -> AnyElement {
        let metadata = self.previews.get(&link.url).map(|p| &p.metadata);
        let thumb = self.previews.get(&link.url).and_then(|p| p.image.clone());
        let host = url::Url::parse(&link.url)
            .ok()
            .and_then(|url| {
                url.host_str()
                    .map(|h| h.trim_start_matches("www.").to_owned())
            })
            .unwrap_or_else(|| link.url.clone());
        let title = metadata
            .and_then(|m| m.title.clone())
            .or_else(|| link.title.clone())
            .unwrap_or_else(|| host.clone());
        let site = metadata.and_then(|m| m.site_name.clone()).unwrap_or(host);
        let url = link.url.clone();
        let copy_url = url.clone();
        let session = link.session_id.clone();
        let tip = url.clone();
        let body = column()
            .flex_1()
            .min_w_0()
            .gap(px(3.))
            .child(
                div()
                    .truncate()
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_size(px(12.))
                    .child(title),
            )
            .when_some(metadata.and_then(|m| m.description.clone()), |s, text| {
                s.child(muted(text, cx).text_size(px(11.)).line_clamp(2))
            })
            .child(
                row()
                    .gap(px(4.))
                    .text_size(px(11.))
                    .text_color(cx.theme().muted_foreground)
                    .child(icon(I::Globe, 11.))
                    .child(label(site)),
            );
        row()
            .id(("link", index))
            .w_full()
            .h(px(88.))
            .gap(px(6.))
            .px(px(8.))
            .rounded(px(8.))
            .bg(cx.theme().foreground.opacity(0.034))
            .cursor_pointer()
            .hover(|s| s.bg(cx.theme().foreground.opacity(0.065)))
            .child(body)
            .when_some(thumb, |s, image| {
                s.child(
                    div()
                        .size(px(56.))
                        .flex_shrink_0()
                        .rounded(px(6.))
                        .overflow_hidden()
                        .child(img(image).size_full().object_fit(ObjectFit::Cover)),
                )
            })
            .child(
                column()
                    .child(
                        tool("copy", I::Copy, "Copy link", cx).on_click(move |_, _, cx| {
                            cx.stop_propagation();
                            copy(copy_url.clone(), cx);
                        }),
                    )
                    .child(
                        tool("origin", I::MessageSquare, "Show in chat", cx).on_click(cx.listener(
                            move |_, _, _, cx| {
                                cx.stop_propagation();
                                cx.emit(InspectorEvent::OpenSession(session.clone()));
                            },
                        )),
                    ),
            )
            .tooltip(move |win, cx| Tooltip::new(tip.clone()).build(win, cx))
            .on_click(cx.listener(move |_, _, _, cx| cx.emit(InspectorEvent::OpenUrl(url.clone()))))
            .into_any_element()
    }

    fn viewer(&self, selection: &Selection, cx: &Context<Self>) -> Div {
        let item = &selection.item;
        let session = item.session_id.clone();
        let name = item.attachment.name.clone();
        let url = item.url();
        let target = crate::location::attachment_target(
            &item.attachment.file_id,
            &name,
            &item.attachment.mime_type,
        );
        let mut controls = row()
            .gap(px(4.))
            .w_full()
            .child(
                tool("close", I::X, "Back to media", cx)
                    .on_click(cx.listener(|this, _, win, cx| this.show(None, win, cx))),
            )
            .child(label(name.clone()))
            .when_some(target, |bar, path| {
                bar.child(
                    tool("open-tab", I::File, "Open in Tab", cx).on_click(cx.listener(
                        move |this, _, window, cx| {
                            this.show(None, window, cx);
                            cx.emit(InspectorEvent::OpenFile(path.clone()));
                        },
                    )),
                )
            })
            .child(
                tool("download", I::Download, "Download original", cx).on_click(cx.listener(
                    move |this, _, _, cx| {
                        transfer::download(
                            this.client.clone(),
                            url.clone(),
                            &name,
                            cx,
                            |this, result, cx| this.error = transfer::reveal(result, cx),
                        );
                    },
                )),
            );
        controls = controls.child(
            tool("session", I::MessageSquare, "Show in chat", cx).on_click(cx.listener(
                move |_, _, _, cx| cx.emit(InspectorEvent::OpenSession(session.clone())),
            )),
        );
        let detail = format!(
            "{} · {}",
            item.attachment.mime_type,
            bytes(item.attachment.size_bytes)
        );
        column()
            .size_full()
            .px(px(10.))
            .pb(px(8.))
            .text_size(px(12.))
            .child(controls)
            .child(
                row()
                    .w_full()
                    .flex_1()
                    .min_h_0()
                    .child(selection.viewer.clone()),
            )
            .child(
                row()
                    .justify_between()
                    .child(
                        tool("prev", I::ChevronLeft, "Previous", cx)
                            .on_click(cx.listener(|this, _, win, cx| this.advance(false, win, cx))),
                    )
                    .child(muted(detail, cx).text_size(px(11.)))
                    .child(
                        tool("next", I::ChevronRight, "Next", cx)
                            .on_click(cx.listener(|this, _, win, cx| this.advance(true, win, cx))),
                    ),
            )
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
            .px(px(10.))
            .child(
                uniform_list(
                    "gallery-list",
                    count,
                    cx.processor(move |this, range: std::ops::Range<usize>, _, cx| {
                        let total = this.page.items.len();
                        this.prepare(range.start * cols..(range.end * cols).min(total), cx);
                        range
                            .map(|r| {
                                let start = r * cols;
                                row()
                                    .gap(px(4.))
                                    .w_full()
                                    .h(px(if this.media { size + 4. } else { 92. }))
                                    .children((start..(start + cols).min(total)).map(|ix| {
                                        match &this.page.items[ix] {
                                            Item::Media(m) => this.tile(m, ix, size, cx),
                                            Item::Link(link) => this.link(link, ix, cx),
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
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let mut view = column()
            .id("gallery")
            .size_full()
            .min_h_0()
            .track_focus(&self.focus)
            .when(self.selected.is_some(), |view| {
                view.key_context(crate::keyboard::MEDIA)
                    .on_action(
                        cx.listener(|this, _: &crate::keyboard::CloseMedia, win, cx| {
                            this.show(None, win, cx)
                        }),
                    )
                    .on_key_down(cx.listener(|this, event: &KeyDownEvent, win, cx| {
                        let mods = event.keystroke.modifiers;
                        if mods.alt || mods.platform || mods.control || mods.shift {
                            return;
                        }
                        match event.keystroke.key.as_str() {
                            "left" => this.advance(false, win, cx),
                            "right" => this.advance(true, win, cx),
                            _ => return,
                        }
                        cx.stop_propagation();
                    }))
            });
        if let Some(item) = &self.selected {
            view = view.child(self.viewer(item, cx));
        } else if !self.page.items.is_empty() {
            view = view.child(self.list(cx));
        } else {
            let (title, message, glyph) = if self.media {
                (
                    "No Media",
                    "Images and videos shared or captured in this workspace’s chats appear here.",
                    I::Images,
                )
            } else {
                (
                    "No Links",
                    "Links mentioned in this workspace’s chats appear here.",
                    I::Link,
                )
            };
            view = view.child(if self.loading.is_some() {
                hint("Loading…", "", glyph, cx)
            } else {
                hint(title, message, glyph, cx)
            });
        }
        if let Some(error) = self.error.clone() {
            view = view.child(
                row()
                    .px(px(10.))
                    .py(px(6.))
                    .child(muted(error, cx).flex_1().text_size(px(11.)))
                    .child(button("retry", "Try Again", true, cx).on_click(
                        cx.listener(|this, _, _, cx| this.load(this.page.items.is_empty(), cx)),
                    )),
            );
        }
        view
    }
}
