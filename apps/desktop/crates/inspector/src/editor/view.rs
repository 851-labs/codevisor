use super::*;
use crate::widgets::*;
use desktop_ui::{column, muted, row};
use gpui_component::{
    ActiveTheme, Sizable,
    input::{Editor, Input},
    text::TextView,
};
use gpui_kit_assets::IconName as I;

impl Source {
    fn can_preview(&self) -> bool {
        matches!(
            paths::extension(&self.path).as_str(),
            "md" | "mdx" | "markdown" | "html" | "htm" | "svg"
        )
    }

    fn keyboard(&mut self, e: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        let key = &e.keystroke;
        if key.key == "escape" && self.show_line {
            self.show_line = false;
            self.editor.update(cx, |s, cx| s.focus(window, cx));
        } else if key.modifiers.secondary(cx) && self.has_text() {
            match key.key.as_str() {
                "s" => self.save(false, cx),
                "g" | "l" => self.prompt_line(window, cx),
                "f" => self.find(key.modifiers.alt, window, cx),
                "h" if !key.modifiers.platform => self.find(true, window, cx),
                "p" if key.modifiers.shift && self.can_preview() => self.preview = !self.preview,
                _ => return,
            }
        } else {
            return;
        }
        cx.stop_propagation();
        cx.notify();
    }

    fn has_text(&self) -> bool {
        self.buffer
            .base
            .as_ref()
            .is_some_and(|s| s.content.is_some())
    }

    fn toolbar(&self, cx: &Context<Self>) -> Div {
        let mut bar = row()
            .gap(px(2.))
            .w_full()
            .flex_shrink_0()
            .px(px(6.))
            .py(px(4.))
            .border_b_1()
            .border_color(cx.theme().border);
        if self.has_text() {
            bar = bar
                .child(
                    button("go-to", "Go to Line", self.show_line, cx)
                        .on_click(cx.listener(|this, _, win, cx| this.prompt_line(win, cx))),
                )
                .child(
                    tool("find", I::Search, "Find", cx)
                        .on_click(cx.listener(|this, _, win, cx| this.find(false, win, cx))),
                )
                .when(self.buffer.editable(), |bar| {
                    bar.child(
                        tool("replace", I::Replace, "Find and replace", cx)
                            .on_click(cx.listener(|this, _, win, cx| this.find(true, win, cx))),
                    )
                })
                .child(
                    tool("wrap", I::TextWrap, "Wrap lines", cx)
                        .when(self.wrap, |s| s.bg(cx.theme().accent))
                        .on_click(cx.listener(|this, _, win, cx| this.toggle_wrap(win, cx))),
                )
                .child(
                    tool("numbers", I::ListOrdered, "Line numbers", cx)
                        .when(self.numbers, |s| s.bg(cx.theme().accent))
                        .on_click(cx.listener(|this, _, win, cx| {
                            this.numbers = !this.numbers;
                            this.editor
                                .update(cx, |s, cx| s.set_line_number(this.numbers, win, cx));
                            cx.notify();
                        })),
                )
                .child(div().flex_1())
                .when(self.can_preview(), |bar| {
                    bar.child(
                        button(
                            "preview",
                            if self.preview { "Source" } else { "Preview" },
                            self.preview,
                            cx,
                        )
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.preview = !this.preview;
                            this.show_line = false;
                            cx.notify();
                        })),
                    )
                })
                .when(self.buffer.editable(), |bar| {
                    bar.child(
                        tool("save", I::Save, "Save", cx)
                            .when(!self.buffer.dirty || self.buffer.saving, |s| {
                                s.opacity(0.45)
                            })
                            .on_click(cx.listener(|this, _, _, cx| this.save(false, cx))),
                    )
                });
        } else if self.picture.is_some() {
            bar = bar
                .child(
                    tool("minus", I::ZoomOut, "Zoom out", cx).on_click(cx.listener(
                        |this, _, _, cx| {
                            this.zoom = (this.zoom / 1.25).max(0.25);
                            cx.notify();
                        },
                    )),
                )
                .child(
                    button("fit", format!("{:.0}%", self.zoom * 100.), false, cx).on_click(
                        cx.listener(|this, _, _, cx| {
                            this.zoom = 1.;
                            cx.notify();
                        }),
                    ),
                )
                .child(tool("plus", I::ZoomIn, "Zoom in", cx).on_click(cx.listener(
                    |this, _, _, cx| {
                        this.zoom = (this.zoom * 1.25).min(8.);
                        cx.notify();
                    },
                )))
                .child(div().flex_1());
        } else {
            bar = bar.child(div().flex_1());
        }
        bar.child(
            tool("reload", I::RefreshCw, "Refresh from disk", cx)
                .on_click(cx.listener(|this, _, win, cx| this.refresh(win, cx))),
        )
        .child(
            tool("download", I::Download, "Save a copy from disk", cx)
                .on_click(cx.listener(|this, _, _, cx| this.download(cx))),
        )
    }

    fn issue(&self, issue: &Issue, cx: &Context<Self>) -> Div {
        let bar = row()
            .gap(px(5.))
            .flex_wrap()
            .px(px(10.))
            .py(px(6.))
            .text_size(px(12.))
            .bg(cx.theme().warning.opacity(0.13));
        match issue {
            Issue::Conflict(latest) => bar
                .child("File changed on disk.")
                .child(
                    button("disk", "Use disk version", false, cx)
                        .on_click(cx.listener(|this, _, win, cx| this.resolve(false, win, cx))),
                )
                .when(latest.writable && latest.content.is_some(), |bar| {
                    bar.child(
                        button("keep", "Keep my edits", true, cx)
                            .on_click(cx.listener(|this, _, win, cx| this.resolve(true, win, cx))),
                    )
                }),
            Issue::Missing => {
                bar.child("File moved or deleted.")
                    .when(self.buffer.editable(), |bar| {
                        bar.child(
                            button("recreate", "Restore file", true, cx)
                                .on_click(cx.listener(|this, _, _, cx| this.save(true, cx))),
                        )
                    })
            }
            Issue::Failure(error) => {
                bar.child(error.clone())
                    .child(button("retry", "Retry", true, cx).on_click(cx.listener(
                        |this, _, win, cx| {
                            if this.buffer.dirty {
                                this.save(false, cx);
                            } else {
                                this.refresh(win, cx);
                            }
                        },
                    )))
            }
        }
    }

    fn footer(&self, cx: &Context<Self>) -> Div {
        let pos = self.editor.read(cx).cursor_position();
        let status = if self.buffer.saving {
            "Saving…"
        } else if self.buffer.dirty {
            "Unsaved"
        } else if self.buffer.editable() {
            "Saved"
        } else {
            "Read-only"
        };
        row()
            .h(px(24.))
            .w_full()
            .flex_shrink_0()
            .gap(px(9.))
            .px(px(8.))
            .text_size(px(11.))
            .text_color(cx.theme().muted_foreground)
            .border_t_1()
            .border_color(cx.theme().border)
            .child(status)
            .child(div().flex_1())
            .when_some(self.buffer.base.as_ref(), |bar, s| bar.child(bytes(s.size)))
            .child(language(&self.path))
            .child(
                button(
                    "position",
                    format!("Ln {}, Col {}", pos.line + 1, pos.character + 1),
                    false,
                    cx,
                )
                .on_click(cx.listener(|this, _, win, cx| this.prompt_line(win, cx))),
            )
    }

    fn markup(&self, cx: &Context<Self>) -> AnyElement {
        let text = self.editor.read(cx).value();
        let path = self.path.clone();
        let weak = cx.weak_entity();
        let view = match paths::extension(&path).as_str() {
            "svg" => {
                return img(Arc::new(Image::from_bytes(
                    ImageFormat::Svg,
                    text.as_bytes().to_owned(),
                )))
                .size_full()
                .object_fit(ObjectFit::Contain)
                .into_any_element();
            }
            "html" | "htm" => TextView::html("html", text),
            _ => TextView::markdown("markdown", text),
        };
        let view = view
            .selectable(true)
            .image_source(|_| ImageSource::Custom(Arc::new(|_, _| None)))
            .on_link_click(move |href, _, _, cx| {
                let event = if paths::web_url(href) {
                    InspectorEvent::OpenUrl(href.to_string())
                } else if !href.contains(':') && !href.starts_with(['#', '/']) {
                    InspectorEvent::OpenFile(paths::absolute(paths::parent(&path), href))
                } else {
                    return;
                };
                let _ = weak.update(cx, |_, cx| cx.emit(event));
            });
        div()
            .id("markup")
            .size_full()
            .overflow_y_scroll()
            .p(px(18.))
            .child(view)
            .into_any_element()
    }

    fn body(&self, cx: &Context<Self>) -> AnyElement {
        if let Some(image) = &self.picture {
            return div()
                .id("picture")
                .size_full()
                .overflow_scroll()
                .child(
                    div().w(relative(self.zoom)).h(relative(self.zoom)).child(
                        img(image.clone())
                            .size_full()
                            .object_fit(ObjectFit::Contain),
                    ),
                )
                .into_any_element();
        }
        if self.has_text() {
            if self.preview {
                return self.markup(cx);
            }
            return Editor::new(&self.editor)
                .appearance(false)
                .bordered(false)
                .readonly(!self.buffer.editable())
                .aria_label(self.path.clone())
                .font_family(cx.theme().mono_font_family.clone())
                .text_size(px(13.))
                .h(relative(1.))
                .w_full()
                .into_any_element();
        }
        if self.loading.is_some() {
            return hint("Loading…", paths::name(&self.path).to_owned(), I::File, cx)
                .into_any_element();
        }
        let reason = self
            .buffer
            .base
            .as_ref()
            .and_then(|b| b.reason.as_deref())
            .unwrap_or("Download a copy to open it in another app.");
        hint("Preview unavailable", reason.to_owned(), I::File, cx).into_any_element()
    }
}

impl Render for Source {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        column()
            .id("source")
            .track_focus(&self.focus)
            .size_full()
            .min_h_0()
            .overflow_hidden()
            .capture_key_down(cx.listener(Self::keyboard))
            .child(self.toolbar(cx))
            .when(self.show_line, |view| {
                view.child(
                    row()
                        .px(px(8.))
                        .py(px(4.))
                        .gap(px(6.))
                        .child("Go to")
                        .child(Input::new(&self.line).small())
                        .child(
                            button("jump", "Go", true, cx)
                                .on_click(cx.listener(|this, _, win, cx| this.go(win, cx))),
                        ),
                )
            })
            .when_some(self.buffer.issue.as_ref(), |view, issue| {
                view.child(self.issue(issue, cx))
            })
            .when_some(self.message.clone(), |view, msg| {
                view.child(muted(msg, cx).p(px(8.)))
            })
            .child(
                column()
                    .flex_1()
                    .w_full()
                    .min_h_0()
                    .overflow_hidden()
                    .child(self.body(cx)),
            )
            .when(self.has_text(), |view| view.child(self.footer(cx)))
    }
}
