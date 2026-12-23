use super::*;
use crate::{keyboard::Document, widgets::*};
use desktop_ui::{column, muted, row};
use gpui_component::{
    ActiveTheme, Sizable,
    input::{Editor, Escape, Input, Replace, Search},
};
use gpui_kit_assets::IconName as I;

impl Source {
    pub(super) fn can_preview(&self) -> bool {
        self.kind == Some(Kind::Svg) || links::has_markup(self.location.name())
    }

    fn command(&mut self, command: &Document, window: &mut Window, cx: &mut Context<Self>) {
        match command {
            Document::Save if self.buffer.editable() => self.save(false, cx),
            Document::GoToLine => self.prompt_line(window, cx),
            Document::TogglePreview if self.can_preview() => self.toggle_preview(window, cx),
            Document::NextMatch | Document::PreviousMatch
                if !self.preview && self.editor.read(cx).search_session().is_active() =>
            {
                self.editor.update(cx, |state, cx| {
                    if *command == Document::NextMatch {
                        state.next_search_match(cx);
                    } else {
                        state.previous_search_match(cx);
                    }
                });
            }
            _ => cx.propagate(),
        }
    }

    fn dismiss(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.reviewing = None;
        self.show_line = false;
        self.focus(window, cx);
        cx.notify();
        cx.stop_propagation();
    }

    pub(super) fn has_text(&self) -> bool {
        self.buffer
            .base
            .as_ref()
            .is_some_and(|s| s.content.is_some())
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
            Issue::Conflict(_) => bar.child("This file changed elsewhere").child(
                button("review", "Review Changes", true, cx)
                    .on_click(cx.listener(|this, _, window, cx| this.review_conflict(window, cx))),
            ),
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
                                this.backup(false, cx);
                            }
                            this.refresh(win, cx);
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
            .child(language(self.location.name()))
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

    fn body(&self, cx: &Context<Self>) -> AnyElement {
        if let Some(viewer) = &self.viewer {
            return viewer.element();
        }
        if self.has_text() {
            return Editor::new(&self.editor)
                .appearance(false)
                .bordered(false)
                .readonly(!self.active() || !self.buffer.editable())
                .aria_label(self.location.name().to_owned())
                .font_family(cx.theme().mono_font_family.clone())
                .text_size(px(13.))
                .h(relative(1.))
                .w_full()
                .into_any_element();
        }
        if self.loading.is_some() {
            return hint("Loading…", self.location.name().to_owned(), I::File, cx)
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
        if let (Some(review), Some(Issue::Conflict(latest))) = (&self.reviewing, &self.buffer.issue)
        {
            return self
                .conflict(review, latest, cx)
                .id("conflict")
                .track_focus(&self.focus)
                .capture_key_down(cx.listener(|this, e: &KeyDownEvent, win, cx| {
                    if e.keystroke.key == "escape" {
                        this.dismiss(win, cx);
                    }
                }));
        }
        column()
            .id("source")
            .track_focus(&self.focus)
            .size_full()
            .min_h_0()
            .overflow_hidden()
            .when(self.has_text(), |view| {
                view.key_context(crate::keyboard::TEXT)
                    .on_action(cx.listener(Self::command))
                    .capture_action(cx.listener(|this, _: &Search, win, cx| {
                        this.find(false, win, cx);
                        cx.stop_propagation();
                    }))
                    .capture_action(cx.listener(|this, _: &Replace, win, cx| {
                        this.find(true, win, cx);
                        cx.stop_propagation();
                    }))
            })
            .when(self.show_line, |view| {
                view.capture_action(cx.listener(|this, _: &Escape, win, cx| {
                    if !this.line.read(cx).is_composing() {
                        this.dismiss(win, cx);
                    }
                }))
            })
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
            .when_some(self.backup_error, |view, error| {
                view.child(
                    row()
                        .gap(px(8.))
                        .p(px(8.))
                        .bg(cx.theme().warning.opacity(0.13))
                        .child(error)
                        .when(self.buffer.dirty || self.rename.pending(), |bar| {
                            bar.child(button("retry-backup", "Retry", true, cx).on_click(
                                cx.listener(|this, _, window, cx| {
                                    if this.rename.pending() {
                                        this.move_backup(window, cx);
                                    } else {
                                        this.backup(false, cx);
                                    }
                                }),
                            ))
                        }),
                )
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
            .when(self.has_text() && !self.preview, |view| {
                view.child(self.footer(cx))
            })
    }
}
