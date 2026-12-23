#[cfg(test)]
use crate::quote::readable;
use crate::{
    TranscriptPane, pictures,
    rows::{Kind, Row},
};
use desktop_ui::{column, icon, row};
use gpui::{
    App, ClipboardItem, Context, Entity, Overflow, SharedString, StyleRefinement, prelude::*, px,
    rems,
};
use gpui_base::ElementExt;
use gpui_component::{
    ActiveTheme,
    menu::{ContextMenuExt, PopupMenuItem},
    text::{RangeHighlight, TextView, TextViewState, TextViewStyle},
};
use gpui_kit_assets::IconName;
use std::{
    collections::HashMap,
    sync::{Arc, Weak},
};

#[derive(Default)]
pub(crate) struct Documents {
    cache: HashMap<String, Document>,
    used: u64,
}

struct Document {
    state: Entity<TextViewState>,
    turn: Weak<crate::model::Turn>,
    used: u64,
    generation: Option<(u64, Option<std::ops::Range<usize>>)>,
}

impl Documents {
    pub fn get<'a>(&self, id: &str, cx: &'a App) -> Option<&'a TextViewState> {
        Some(self.cache.get(id)?.state.read(cx))
    }

    pub fn is_selected(&self, id: &str, cx: &App) -> bool {
        self.cache
            .get(id)
            .is_some_and(|doc| !doc.state.read(cx).selected_text().is_empty())
    }

    fn state(&mut self, row: &Row, cx: &mut Context<TranscriptPane>) -> &mut Document {
        self.used += 1;
        if self.cache.len() >= 96 && !self.cache.contains_key(&row.id) {
            self.cache.retain(|_, doc| self.used - doc.used < 72);
        }
        let turn = Arc::downgrade(&row.turn);
        let text = row.text().unwrap_or_default();
        let doc = self.cache.entry(row.id.clone()).or_insert_with(|| {
            let source = markdown_source(row, text);
            let state = cx.new(|cx| {
                TextViewState::markdown(&source, cx)
                    .selectable(true)
                    .hit_testable(true)
                    .scrollable(false)
            });
            let id = row.id.clone();
            cx.observe(&state, move |pane, _, cx| {
                if let Some(index) = pane.rows.iter().position(|r| r.id() == id) {
                    pane.list.remeasure_items(index..index + 1);
                    cx.notify();
                }
            })
            .detach();
            Document {
                state,
                turn: turn.clone(),
                used: 0,
                generation: None,
            }
        });
        // Attachment metadata can arrive without a change in Markdown text.
        if !doc.turn.ptr_eq(&turn) {
            let source = markdown_source(row, text);
            doc.state
                .update(cx, |state, cx| state.set_text(&source, cx));
            doc.turn = turn;
            doc.generation = None;
        }
        doc.used = self.used;
        doc
    }
}

fn markdown_source(row: &Row, text: &str) -> String {
    match &row.kind {
        Kind::User => crate::quote::prompt(text),
        Kind::Fragment(_, range) => row.turn.projection().display(range, text),
        _ => text.to_owned(),
    }
}

pub(crate) fn quote(role: &str, id: &str, text: &str) -> String {
    let id = id.replace('&', "&amp;").replace('"', "&quot;");
    format!(
        r#"<codevisor-quote role="{role}" message="{id}">{}</codevisor-quote> "#,
        text.trim_matches('\n')
    )
}

pub(crate) fn copy_button(text: SharedString, cx: &App) -> impl IntoElement + use<> {
    row()
        .id("copy")
        .size(px(22.))
        .justify_center()
        .rounded(px(5.))
        .cursor_pointer()
        .text_color(cx.theme().muted_foreground)
        .hover(|style| {
            style
                .bg(cx.theme().accent)
                .text_color(cx.theme().foreground)
        })
        .child(icon(IconName::Copy, 13.))
        .on_click(move |_, _, cx| {
            cx.stop_propagation();
            cx.write_to_clipboard(ClipboardItem::new_string(text.to_string()));
        })
}

pub(crate) fn code(source: SharedString, id: String) -> TextView {
    let mut style = StyleRefinement::default().max_h(px(360.));
    style.overflow.y = Some(Overflow::Scroll);
    TextView::markdown(id, source)
        .style(TextViewStyle::default().code_block(style))
        .scrollable(false)
        .selectable(true)
        .code_block_actions(|block, _, cx| copy_button(block.code(), cx))
}

impl TranscriptPane {
    pub(crate) fn document(
        &mut self,
        index: usize,
        r: &Row,
        cx: &mut Context<Self>,
    ) -> impl IntoElement + use<> {
        let doc = self.documents.state(r, cx);
        let state = doc.state.clone();
        let user = r.kind == Kind::User;
        let selection = self
            .selection
            .extent
            .as_ref()
            .and_then(|span| span.range(index));
        let generation = (self.search.generation, selection.clone());
        if doc.generation.as_ref() != Some(&generation) && !state.read(cx).is_parsing() {
            doc.generation = Some(generation);
            let rendered = state.read(cx).rendered_text();
            let mut highlights = Vec::new();
            let mut reveal = None;
            if let Some(range) = selection
                && !rendered.as_str().is_empty()
            {
                let text = rendered.as_str();
                highlights.push(RangeHighlight::new(
                    text.floor_char_boundary(range.start)..text.floor_char_boundary(range.end),
                    cx.theme().selection,
                ));
            } else if self.search.results.count > 0 {
                for (range, active) in self.search.results.highlights(&r.id, rendered.as_str()) {
                    if active {
                        reveal = Some(range.clone());
                    }
                    highlights.push(RangeHighlight::new(
                        range,
                        cx.theme().warning.opacity(if active { 0.7 } else { 0.32 }),
                    ));
                }
            }
            state.update(cx, |state, cx| {
                if highlights.is_empty() {
                    state.clear_range_highlights(cx);
                } else {
                    let _ = state.set_range_highlights(highlights, cx);
                }
                if let Some(range) = reveal {
                    let _ = state.reveal_range(range, cx);
                }
            });
        }
        let thumbnails = self.media.thumbnails.clone();
        let row_id = r.id.clone();
        let weak = cx.weak_entity();
        let mut table = StyleRefinement::default();
        table.overflow.x = Some(Overflow::Scroll);
        let view = TextView::new(&state)
            .selectable(true)
            .scrollable(false)
            .stream_fade(r.turn.item.is_generating)
            .style(
                TextViewStyle::default()
                    .paragraph_gap(rems(if user { 0. } else { 0.75 }))
                    .table(table),
            )
            .code_block_actions(|block, _, cx| copy_button(block.code(), cx))
            .table_actions(|table, _, cx| copy_button(table.markdown.clone().into(), cx))
            .image_source(move |uri| pictures::markdown_image(&thumbnails, &row_id, uri.as_ref()))
            .on_link_click(move |url, _, window, cx| {
                let _ = weak.update(cx, |pane, cx| {
                    if user && let Some(id) = url.strip_prefix(crate::quote::PREFIX) {
                        pane.reveal_quote(id, cx);
                    } else {
                        pane.open_link(url, window, cx);
                    }
                });
            });
        let weak = cx.weak_entity();
        let message = r.clone();
        let action = move |add, window: &mut gpui::Window, cx: &mut App| {
            let _ = weak.update(cx, |pane, cx| {
                let target = pane.action_target(index, &message, window, cx);
                pane.message_action(&target, add, cx);
            });
        };
        let copy = action.clone();
        let add = action;
        let hover = row()
            .when(self.selection.has_button(), |d| {
                d.keep_text_selection("message-actions")
            })
            .on_mouse_down(gpui::MouseButton::Left, |_, _, cx| cx.stop_propagation())
            .absolute()
            .bottom_0()
            .when(user, |d| d.right_0())
            .when(!user, |d| d.left_0())
            .invisible()
            .group_hover("message", |style| style.visible())
            .rounded(px(6.))
            .bg(cx.theme().background)
            .text_color(cx.theme().muted_foreground)
            .child(
                row()
                    .id("copy-message")
                    .p(px(4.))
                    .cursor_pointer()
                    .hover(|s| s.text_color(cx.theme().foreground))
                    .child(icon(IconName::Copy, 12.))
                    .on_click(move |_, window, cx| copy(false, window, cx)),
            )
            .child(
                row()
                    .id("quote-message")
                    .p(px(4.))
                    .cursor_pointer()
                    .hover(|s| s.text_color(cx.theme().foreground))
                    .child(icon(IconName::MessageSquareQuote, 12.))
                    .on_click(move |_, window, cx| add(true, window, cx)),
            );
        let bubble = cx
            .theme()
            .foreground
            .opacity(if cx.theme().is_dark() { 0.12 } else { 0.078 });
        let message = r.clone();
        let weak = cx.weak_entity();
        let body = column()
            .min_w_0()
            .max_w_full()
            .when(user, |d| {
                d.px(px(12.))
                    .py(px(8.))
                    .rounded(px(16.))
                    .bg(bubble)
                    .line_height(px(16.))
            })
            .when(!user, |d| d.w_full().line_height(px(18.)))
            .child(view);
        // Include the actions in the hover target without moving the next row.
        column()
            .id("text")
            .relative()
            .min_w_0()
            .max_w_full()
            .when(!user, |d| d.w_full())
            .group("message")
            .pb(px(22.))
            .mb(px(-22.))
            .child(body)
            .child(hover)
            .context_menu(move |menu, window, cx| {
                let Ok(target) = weak.update(cx, |pane, cx| {
                    pane.action_target(index, &message, window, cx)
                }) else {
                    return menu;
                };
                let weak = weak.clone();
                let action = move |add, cx: &mut App| {
                    let _ = weak.update(cx, |pane, cx| pane.message_action(&target, add, cx));
                };
                let copy = action.clone();
                menu.item(PopupMenuItem::new("Copy").on_click(move |_, _, cx| copy(false, cx)))
                    .item(
                        PopupMenuItem::new("Add to Chat")
                            .on_click(move |_, _, cx| action(true, cx)),
                    )
            })
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn composer_quote_round_trips_multiline_text() {
        let text = quote("assistant", "id&1", "\nline 1\nline 2\n");
        assert_eq!(
            text,
            "<codevisor-quote role=\"assistant\" message=\"id&amp;1\">line 1\nline 2</codevisor-quote> "
        );
        assert_eq!(
            readable(&format!("About {text}here")),
            "About “line 1\nline 2” here"
        );
        assert_eq!(
            readable("<codevisor-quote>unfinished"),
            "<codevisor-quote>unfinished"
        );
    }
}
