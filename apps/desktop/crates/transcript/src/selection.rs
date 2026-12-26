mod pointer;
mod text;

use crate::{
    TranscriptPane,
    drag::{Endpoint, Extent},
    question::Request,
    rows::{Line, Row},
};
use desktop_media::clipboard;
use desktop_ui::{icon, muted, row};
use gpui::{
    App, Bounds, Context, FontWeight, MouseButton, Pixels, Point, Window, div, point, prelude::*,
    px,
};
use gpui_base::{ElementExt, TextSelection};
use gpui_component::{
    ActiveTheme,
    input::{Copy, SelectAll},
};
use gpui_kit_assets::IconName;
use text::{Excerpt, has_content, transcript_text};

const ADD_HINT: &str = if cfg!(target_os = "macos") {
    "⌘L"
} else {
    "Ctrl+L"
};
const BUTTON_WIDTH: f32 = if cfg!(target_os = "macos") {
    142.
} else {
    164.
};
const BUTTON_HEIGHT: f32 = 28.;

fn button_origin(
    viewport: Bounds<Pixels>,
    caret: Bounds<Pixels>,
    anchor_x: Pixels,
) -> Point<Pixels> {
    let padding = px(4.);
    let gap = padding + px(2.);
    let width = px(BUTTON_WIDTH);
    let height = px(BUTTON_HEIGHT);
    let above = caret.top() - gap - height;
    let y = if above >= viewport.top() + padding {
        above
    } else {
        caret.bottom() + gap
    };
    let x = anchor_x - width * 0.5;
    point(
        (x - viewport.left())
            .min(viewport.size.width - width - padding)
            .max(padding),
        (y - viewport.top())
            .min(viewport.size.height - height - padding)
            .max(padding),
    )
}

#[derive(Default)]
pub(crate) struct Selection {
    pub extent: Option<Extent>,
    pub anchor: Option<Endpoint>,
    pub scrolling: bool,
    button: Option<Point<Pixels>>,
}

impl Selection {
    pub fn has_button(&self) -> bool {
        self.button.is_some()
    }

    fn interacting(&self) -> bool {
        self.anchor.is_some() || self.has_button()
    }

    pub fn remap(&mut self, lines: &[Line]) {
        if self.extent.as_mut().is_some_and(|span| !span.remap(lines))
            || self
                .anchor
                .as_mut()
                .is_some_and(|point| !point.remap(lines))
        {
            *self = Self::default();
        }
    }

    pub fn did_scroll(&mut self) {
        if !matches!(self.extent, Some(Extent::All)) {
            self.button = None;
        }
    }
}

#[derive(Clone)]
pub(crate) enum Target {
    Rows(Extent),
    Message(Excerpt),
}

impl TranscriptPane {
    pub fn allows_chat_input(&self, question: Option<&Request>, window: &Window, cx: &App) -> bool {
        self.interactive()
            && window.is_window_active()
            && !window.has_active_prompt()
            && !self.plugins.covered
            && !self.plugin_obscured()
            && self.pending_question() == question
            && !self.question_focused(window, cx)
            && self.selection.extent.is_none()
            && !self.selection.interacting()
            && (self.focus.is_focused(window)
                || self
                    .documents
                    .focused(window, cx)
                    .is_some_and(|state| !state.is_selecting()))
            && TextSelection::touch_selection(window, cx).is_none_or(|selection| {
                selection.dragging().is_none() && selection.bounds().is_none()
            })
    }

    pub fn add_selection_to_chat(&mut self, window: &mut Window, cx: &mut Context<Self>) -> bool {
        if !self.interactive()
            || self.has_open_bot_thread()
            || self.media.viewer.is_some()
            || self.selection.anchor.is_some()
            || !self.transcript_focused(window, cx)
        {
            return false;
        }
        let Some(target) = self.selected_target(window, cx) else {
            return false;
        };
        self.message_action(&target, true, window, cx)
    }

    fn transcript_focused(&self, window: &Window, cx: &App) -> bool {
        self.focus.is_focused(window) || self.documents.focused(window, cx).is_some()
    }

    fn selected_target(&self, window: &mut Window, cx: &mut App) -> Option<Target> {
        if let Some(extent) = &self.selection.extent {
            has_content(&self.rows, extent).then_some(())?;
            return Some(Target::Rows(extent.clone()));
        }
        if !TextSelection::has_selection(window, cx) {
            return None;
        }
        let text = TextSelection::selected_text(window, cx);
        if text.trim().is_empty() {
            return None;
        }
        self.mounted_excerpt(&text, cx).map(Target::Message)
    }

    pub(crate) fn clear_transcript_selection(
        &mut self,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.focus.contains_focused(window, cx)
            && !self.find_focused(window, cx)
            && !self.question_focused(window, cx)
            && !self.plugin_focused(window, cx)
        {
            TextSelection::clear(window, cx);
        }
        self.reset_selection(cx);
    }

    pub(crate) fn select_transcript(
        &mut self,
        _: &SelectAll,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.media.viewer.is_some()
            || !self.transcript_focused(window, cx)
            || !has_content(&self.rows, &Extent::All)
        {
            return;
        }
        TextSelection::clear(window, cx);
        window.focus(&self.focus, cx);
        self.selection = Selection {
            extent: Some(Extent::All),
            ..Default::default()
        };
        self.selection.button = self.button_position(None, cx);
        cx.stop_propagation();
        cx.notify();
    }

    pub(crate) fn copy_selection(&mut self, _: &Copy, window: &mut Window, cx: &mut Context<Self>) {
        if self.question_focused(window, cx)
            || self.plugin_focused(window, cx)
            || self.find_focused(window, cx)
        {
            return;
        }
        if let Some(viewer) = &self.media.viewer {
            if let Some(text) = viewer.selected_text(window, cx) {
                crate::media::copy_text(text, cx);
            } else {
                self.copy_preview(cx);
            }
        } else if let Some(extent) = &self.selection.extent {
            self.use_extent(extent.clone(), false, cx);
        } else {
            let text = TextSelection::selected_text(window, cx);
            if text.is_empty() {
                return;
            }
            if let Some(selection) = self.mounted_excerpt(&text, cx) {
                selection.copy(cx);
            } else {
                crate::media::copy_text(text, cx);
            }
        }
        cx.stop_propagation();
    }

    fn use_extent(&self, mut extent: Extent, add: bool, cx: &mut Context<Self>) -> bool {
        if !extent.remap(&self.rows) {
            return false;
        }
        if !add {
            clipboard::invalidate(cx);
        }
        let generation = clipboard::generation(cx);
        let lines = self.rows.clone();
        desktop_ui::run(
            cx,
            async move { Ok(transcript_text(&lines, &extent)) },
            move |_, result, cx| {
                if let Ok(Some(selection)) = result {
                    if add {
                        selection.add(cx);
                    } else if clipboard::generation(cx) == generation {
                        selection.copy(cx);
                    }
                }
            },
        )
        .detach();
        true
    }

    pub(crate) fn reset_selection(&mut self, cx: &mut Context<Self>) {
        if self.selection.extent.is_some() || self.selection.interacting() {
            self.selection = Selection::default();
            cx.notify();
        }
    }

    pub(crate) fn selection_ended(
        &mut self,
        event: &gpui::MouseUpEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let position = event.position;
        if self.selection.anchor.take().is_some() {
            if let Some(extent) = &self.selection.extent
                && !has_content(&self.rows, extent)
            {
                self.selection.extent = None;
            }
            cx.notify();
        }
        cx.on_next_frame(window, move |pane, window, cx| {
            if !pane.interactive()
                || matches!(pane.selection.extent, Some(Extent::All))
                || pane.selection.anchor.is_some()
                || !pane.transcript_focused(window, cx)
                || pane.selected_target(window, cx).is_none()
            {
                return;
            }
            pane.selection.button = pane.button_position(Some(position), cx);
            cx.notify();
        });
    }

    fn button_position(&self, pointer: Option<Point<Pixels>>, cx: &App) -> Option<Point<Pixels>> {
        self.interactive().then_some(())?;
        let viewport = self.list.viewport_bounds();
        let caret = self.selection_caret(pointer.unwrap_or_else(|| viewport.bottom_right()), cx)?;
        Some(button_origin(
            viewport,
            caret,
            pointer.map_or(caret.right(), |p| p.x),
        ))
    }

    pub(crate) fn action_target(
        &self,
        index: usize,
        row: &Row,
        window: &mut Window,
        cx: &mut App,
    ) -> Target {
        let selected = self
            .selection
            .extent
            .as_ref()
            .is_some_and(|extent| extent.range(index).is_some())
            || self.documents.is_selected(&row.id, cx);
        if selected && let Some(target) = self.selected_target(window, cx) {
            return target;
        }
        Target::Message(Excerpt::message(row))
    }

    pub(crate) fn message_action(
        &mut self,
        target: &Target,
        add: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        if add && !self.interactive() {
            return false;
        }
        let accepted = match target {
            Target::Rows(extent) => self.use_extent(extent.clone(), add, cx),
            Target::Message(excerpt) if excerpt.prompt.text.trim().is_empty() => false,
            Target::Message(excerpt) => {
                if add {
                    excerpt.add(cx);
                } else {
                    excerpt.copy(cx);
                }
                true
            }
        };
        if add && accepted {
            self.clear_transcript_selection(window, cx);
        }
        accepted
    }

    pub(crate) fn selection_button(
        &self,
        cx: &mut Context<Self>,
    ) -> Option<impl IntoElement + use<>> {
        let point = self.selection.button?;
        Some(
            row()
                .id("add-selection")
                .absolute()
                .left(point.x)
                .top(point.y)
                .keep_text_selection("preserve-selection")
                .w(px(BUTTON_WIDTH))
                .h(px(BUTTON_HEIGHT))
                .justify_center()
                .px(px(12.))
                .py(px(6.))
                .gap(px(6.))
                .rounded_full()
                .shadow_sm()
                .bg(cx.theme().background)
                .text_size(px(12.))
                .line_height(px(16.))
                .cursor_pointer()
                .occlude()
                .role(gpui::Role::Button)
                .aria_label("Add selection to chat")
                .tooltip(|window, cx| {
                    gpui_component::tooltip::Tooltip::new(format!(
                        "Quote the selected text in your next message ({ADD_HINT})"
                    ))
                    .build(window, cx)
                })
                .child(icon(IconName::MessageSquareQuote, 13.))
                .child(div().font_weight(FontWeight::MEDIUM).child("Add to Chat"))
                .child(muted(ADD_HINT, cx))
                .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                .on_click(cx.listener(|pane, _, window, cx| {
                    pane.add_selection_to_chat(window, cx);
                })),
        )
    }
}

#[cfg(test)]
mod tests;
