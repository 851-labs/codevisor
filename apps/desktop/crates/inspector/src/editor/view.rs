use super::*;
use crate::{Document, widgets::*};
use desktop_ui::{column, muted, row};
use gpui_component::{
    ActiveTheme, Disableable, Sizable, Size as InputSize, Theme,
    button::{Button, ButtonVariants},
    input::{Editor, Escape, GutterStyle, Input, Replace, Search},
};
use gpui_kit_assets::IconName as I;
use std::sync::LazyLock;

const VERTICAL_INSET: Pixels = px(16.);
const NUMBER_TO_TEXT: Pixels = px(18.);
const FOLD_COLUMN: Pixels = px(18.);
static TABULAR_DIGITS: LazyLock<FontFeatures> =
    LazyLock::new(|| FontFeatures(vec![("tnum".into(), 1)].into()));

#[cfg(target_os = "macos")]
struct SourceFont(Option<SharedString>);

#[cfg(target_os = "macos")]
impl Global for SourceFont {}

#[cfg(target_os = "macos")]
pub(super) fn register_source_font(cx: &mut App) {
    if cx.has_global::<SourceFont>() {
        return;
    }
    let system = cx.text_system();
    let family = std::fs::read("/System/Library/Fonts/SFNSMono.ttf")
        .ok()
        .and_then(|bytes| system.add_fonts(vec![bytes.into()]).ok())
        .and_then(|()| {
            let mut face = font(".SF NS Mono");
            face.features = TABULAR_DIGITS.clone();
            let id = system.resolve_font(&face);
            system
                .get_font_for_id(id)
                .filter(|resolved| resolved.family == face.family)
        })
        .map(|face| face.family);
    cx.set_global(SourceFont(family));
}

pub(super) fn source_family(cx: &App) -> SharedString {
    #[cfg(target_os = "macos")]
    if let Some(SourceFont(Some(family))) = cx.try_global::<SourceFont>() {
        return family.clone();
    }
    cx.theme().mono_font_family.clone()
}

fn gutter(theme: &Theme) -> GutterStyle {
    GutterStyle::default()
        .with_line_number_font_family(theme.font_family.clone())
        .with_line_number_font_size(px(11.))
        .with_line_number_color(theme.muted_foreground)
        .with_active_line_number_color(theme.muted_foreground)
        .with_gap(NUMBER_TO_TEXT - FOLD_COLUMN)
}

impl Source {
    pub(super) fn can_preview(&self) -> bool {
        self.kind.is_some_and(Kind::supports_source)
            || media::Preview::document(self.location.name()).is_some()
    }

    pub(crate) fn can_dispatch(&self, command: Document, cx: &App) -> bool {
        if !self.can_find(cx) {
            return false;
        }
        match command {
            Document::Save => self.editable(cx) && self.buffer(cx).can_save(false),
            Document::GoToLine => true,
            Document::TogglePreview => self.preview_action(cx).is_some(),
            Document::NextMatch | Document::PreviousMatch => self.can_step(cx),
        }
    }

    pub(crate) fn dispatch(
        &mut self,
        command: Document,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        if !self.can_dispatch(command, cx) {
            return false;
        }
        match command {
            Document::Save => self.save(false, cx),
            Document::GoToLine => self.prompt_line(window, cx),
            Document::TogglePreview => {
                if !self.stop_editing(window, cx) {
                    self.toggle_preview(window, cx);
                }
            }
            Document::NextMatch => self.find_step(false, window, cx),
            Document::PreviousMatch => self.find_step(true, window, cx),
        }
        true
    }

    fn command(&mut self, command: &Document, window: &mut Window, cx: &mut Context<Self>) {
        if !self.dispatch(*command, window, cx) {
            cx.propagate();
        }
    }

    fn dismiss(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.reviewing = None;
        self.show_line = false;
        self.resume_focus(window, cx);
        cx.notify();
        cx.stop_propagation();
    }

    pub(super) fn has_text(&self, cx: &App) -> bool {
        self.buffer(cx)
            .base
            .as_ref()
            .is_some_and(|s| s.content.is_some())
    }

    pub(super) fn editable(&self, cx: &App) -> bool {
        self.document.read(cx).active() && self.buffer(cx).editable() && self.editing_allowed(cx)
    }

    fn line_prompt(&self, cx: &Context<Self>) -> Div {
        let valid = parse_position(&self.line.read(cx).value()).is_some();
        row()
            .px(px(8.))
            .py(px(4.))
            .gap(px(6.))
            .child("Go to")
            .child(
                div().min_w_0().flex_1().child(
                    Input::new(&self.line)
                        .small()
                        .aria_label("Line number and optional column"),
                ),
            )
            .child(
                Button::new("cancel-jump")
                    .small()
                    .ghost()
                    .label("Cancel")
                    .on_click(cx.listener(|this, _, win, cx| this.dismiss(win, cx))),
            )
            .child(
                Button::new("jump")
                    .small()
                    .primary()
                    .label("Go")
                    .disabled(!valid)
                    .on_click(cx.listener(|this, _, win, cx| this.go(win, cx))),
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
            Issue::Conflict(_) if !self.editing_allowed(cx) => {
                bar.child("This file changed elsewhere. Open the editor to review the changes.")
            }
            Issue::Conflict(_) => bar.child("This file changed elsewhere").child(
                button("review", "Review Changes", true, cx)
                    .on_click(cx.listener(|this, _, window, cx| this.review_conflict(window, cx))),
            ),
            Issue::Missing => bar.child("File moved or deleted.").when(
                self.editing_allowed(cx) && self.buffer(cx).dirty && self.buffer(cx).can_save(true),
                |bar| {
                    bar.child(
                        button("recreate", "Restore file", true, cx)
                            .on_click(cx.listener(|this, _, _, cx| this.save(true, cx))),
                    )
                },
            ),
            Issue::Failure(error) => {
                bar.child(error.clone())
                    .child(button("retry", "Retry", true, cx).on_click(cx.listener(
                        |this, _, win, cx| {
                            if this.buffer(cx).dirty {
                                this.document.update(cx, |doc, cx| doc.backup(false, cx));
                            }
                            this.refresh(win, cx);
                        },
                    )))
            }
        }
    }

    fn legacy_notice(&self, cx: &Context<Self>) -> Option<Div> {
        let doc = self.document.read(cx);
        if self.lightbox.is_some() || !doc.active() || doc.legacy_backup.is_none() {
            return None;
        }
        Some(
            row()
                .gap(px(6.))
                .flex_wrap()
                .px(px(10.))
                .py(px(6.))
                .text_size(px(12.))
                .bg(cx.theme().warning.opacity(0.13))
                .child("An older local backup for this path may belong to another machine.")
                .child(
                    button("save-legacy-copy", "Save a Copy…", true, cx).on_click(
                        cx.listener(|this, _, window, cx| this.save_legacy_copy(window, cx)),
                    ),
                )
                .child(
                    button("dismiss-legacy", "Dismiss", false, cx)
                        .on_click(cx.listener(|this, _, _, cx| this.dismiss_legacy_backup(cx))),
                ),
        )
    }

    fn footer(&self, cx: &Context<Self>) -> Div {
        let pos = self.editor.read(cx).cursor_position();
        let status = if self.buffer(cx).saving {
            "Saving…"
        } else if self.buffer(cx).dirty {
            "Unsaved"
        } else if self.buffer(cx).editable() {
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
            .when_some(self.buffer(cx).base.as_ref(), |bar, s| {
                bar.child(bytes(s.size))
            })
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

    fn source_editor(&self, cx: &App) -> Editor {
        let theme = cx.theme();
        Editor::new(&self.editor)
            .appearance(false)
            .bordered(false)
            .readonly(!self.editable(cx))
            .aria_label(self.location.name().to_owned())
            .font_family(source_family(cx))
            .font_features(TABULAR_DIGITS.clone())
            .text_size(px(13.))
            .line_height(px(16.))
            .gutter_style(gutter(theme))
            .py(VERTICAL_INSET - InputSize::default().input_py())
            .h(relative(1.))
            .w_full()
    }

    fn body(&self, cx: &Context<Self>) -> AnyElement {
        if let Some(viewer) = &self.viewer {
            return viewer.element();
        }
        if self.has_text(cx) {
            return self.source_editor(cx).into_any_element();
        }
        if self.document.read(cx).loading.is_some() {
            return hint("Loading…", self.location.name().to_owned(), I::File, cx)
                .into_any_element();
        }
        let reason = self
            .buffer(cx)
            .base
            .as_ref()
            .and_then(|b| b.reason.as_deref())
            .unwrap_or("Download a copy to open it in another app.");
        hint("Preview unavailable", reason.to_owned(), I::File, cx).into_any_element()
    }
}

impl Render for Source {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if let (Some(review), Some(Issue::Conflict(latest))) =
            (&self.reviewing, &self.buffer(cx).issue)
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
        if self.viewer.is_none() && self.has_text(cx) {
            self.pending_viewport = None;
        }
        column()
            .id("source")
            .track_focus(&self.focus)
            .size_full()
            .min_h_0()
            .overflow_hidden()
            .when(self.can_find(cx), |view| {
                view.key_context(crate::keyboard::TEXT)
                    .on_action(cx.listener(Self::command))
                    .capture_action(cx.listener(Self::newline))
                    .capture_action(cx.listener(Self::tab))
                    .capture_action(cx.listener(Self::backtab))
                    .capture_action(cx.listener(|this, _: &Search, win, cx| {
                        this.find(false, win, cx);
                        cx.stop_propagation();
                    }))
                    .capture_action(cx.listener(|this, _: &Replace, win, cx| {
                        this.find(true, win, cx);
                        cx.stop_propagation();
                    }))
            })
            .when(self.show_line && self.can_find(cx), |view| {
                view.capture_action(cx.listener(|this, _: &Escape, win, cx| {
                    if !this.line.read(cx).is_composing() {
                        this.dismiss(win, cx);
                    }
                }))
                .child(self.line_prompt(cx))
            })
            .when_some(self.active_find(cx), |view, search| {
                view.capture_action(cx.listener(Self::dismiss_find))
                    .child(self.find_bar(search, cx))
            })
            .when_some(self.buffer(cx).issue.as_ref(), |view, issue| {
                view.child(self.issue(issue, cx))
            })
            .when_some(self.document.read(cx).backup_error, |view, error| {
                view.child(
                    row()
                        .gap(px(8.))
                        .p(px(8.))
                        .bg(cx.theme().warning.opacity(0.13))
                        .child(error)
                        .when(
                            self.buffer(cx).dirty || self.document.read(cx).rename.pending(),
                            |bar| {
                                bar.child(button("retry-backup", "Retry", true, cx).on_click(
                                    cx.listener(|this, _, _, cx| {
                                        this.document.update(cx, SharedDocument::retry_backup);
                                    }),
                                ))
                            },
                        ),
                )
            })
            .children(self.legacy_notice(cx))
            .when_some(self.message.clone(), |view, msg| {
                view.child(muted(msg, cx).p(px(8.)))
            })
            .child(
                column()
                    .flex_1()
                    .w_full()
                    .min_h_0()
                    .overflow_hidden()
                    .child(self.body(cx))
                    .when(!self.preview && self.has_matches(cx), |body| {
                        self.track_find_viewport(body, cx)
                    }),
            )
            .when(
                self.has_text(cx)
                    && !self.preview
                    && (self.buffer(cx).dirty
                        || self.buffer(cx).saving
                        || !self.buffer(cx).editable()),
                |view| view.child(self.footer(cx)),
            )
    }
}
