use crate::quote::readable;
use crate::{
    TranscriptEvent, TranscriptPane, media,
    rows::{Kind, Row},
};
use desktop_ui::{column, icon, row};
use gpui::{
    App, ClipboardItem, Context, Entity, Overflow, SharedString, StyleRefinement, prelude::*, px,
    rems,
};
use gpui_component::{
    ActiveTheme,
    menu::{ContextMenuExt, PopupMenuItem},
    text::{RangeHighlight, TextView, TextViewState, TextViewStyle},
};
use gpui_kit_assets::IconName;
use std::{collections::HashMap, sync::Arc};

#[derive(Default)]
pub(crate) struct Documents {
    cache: HashMap<String, Document>,
    used: u64,
}

struct Document {
    state: Entity<TextViewState>,
    original: Arc<str>,
    used: u64,
    generation: Option<u64>,
}

impl Documents {
    fn state(&mut self, row: &Row, cx: &mut Context<TranscriptPane>) -> &mut Document {
        self.used += 1;
        if self.cache.len() >= 96 && !self.cache.contains_key(&row.id) {
            self.cache.retain(|_, doc| self.used - doc.used < 72);
        }
        let text = row.text().unwrap_or_default();
        let doc = self.cache.entry(row.id.clone()).or_insert_with(|| {
            let source = markdown_source(row, text);
            let state = cx.new(|cx| {
                TextViewState::markdown(&source, cx)
                    .selectable(true)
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
                original: Arc::from(text),
                used: 0,
                generation: None,
            }
        });
        if doc.original.as_ref() != text {
            let source = markdown_source(row, text);
            doc.state
                .update(cx, |state, cx| state.set_text(&source, cx));
            doc.original = Arc::from(text);
            doc.generation = None;
        }
        doc.used = self.used;
        doc
    }
}

fn markdown_source(row: &Row, text: &str) -> String {
    if row.kind != Kind::User {
        return text.to_owned();
    }
    crate::quote::prompt(text)
}

fn quote(role: &str, id: &str, text: &str) -> String {
    let id = id.replace('&', "&amp;").replace('"', "&quot;");
    format!(
        r#"<codevisor-quote role="{role}" message="{id}">{}</codevisor-quote> "#,
        text.trim_matches('\n')
    )
}

fn selected(state: &Entity<TextViewState>, original: &str, cx: &App) -> String {
    let selection = state.read(cx).selected_text();
    if selection.is_empty() {
        original.to_owned()
    } else {
        selection
    }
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
    pub(crate) fn document(&mut self, r: &Row, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let doc = self.documents.state(r, cx);
        let state = doc.state.clone();
        let user = r.kind == Kind::User;
        if doc.generation != Some(self.search.generation) && !state.read(cx).is_parsing() {
            doc.generation = Some(self.search.generation);
            let rendered = state.read(cx).rendered_text();
            let mut highlights = Vec::new();
            let mut reveal = None;
            if self.search.results.count > 0 {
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
        let client = self.client.clone();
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
            .image_source(move |uri| media::source(&client, uri.as_ref(), false))
            .on_link_click(move |url, _, _, cx| {
                let _ = weak.update(cx, |pane, cx| {
                    if user && let Some(id) = url.strip_prefix(crate::quote::PREFIX) {
                        pane.reveal_quote(id, cx);
                    } else {
                        pane.open_link(url, cx);
                    }
                });
            });
        let item = &r.turn.item;
        let id = if user {
            item.message_id.as_ref().unwrap_or(&item.id)
        } else {
            &item.id
        }
        .to_ascii_uppercase();
        let role = item.role.clone();
        let original = doc.original.clone();
        let copy = {
            let original = original.clone();
            let state = state.clone();
            move |cx: &mut App| {
                let text = selected(&state, &original, cx);
                cx.write_to_clipboard(ClipboardItem::new_string(if user {
                    readable(&text)
                } else {
                    text
                }));
            }
        };
        let weak = cx.weak_entity();
        let add = move |cx: &mut App| {
            let text = selected(&state, &original, cx);
            let _ = weak.update(cx, |_, cx| {
                let text = if user { readable(&text) } else { text };
                cx.emit(TranscriptEvent::Quote(quote(&role, &id, &text)))
            });
        };
        let copy_menu = copy.clone();
        let add_menu = add.clone();
        let hover = row()
            .absolute()
            .bottom(px(-22.))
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
                    .on_click(move |_, _, cx| copy(cx)),
            )
            .child(
                row()
                    .id("quote-message")
                    .p(px(4.))
                    .cursor_pointer()
                    .hover(|s| s.text_color(cx.theme().foreground))
                    .child(icon(IconName::MessageSquareQuote, 12.))
                    .on_click(move |_, _, cx| add(cx)),
            );
        let bubble = cx
            .theme()
            .foreground
            .opacity(if cx.theme().is_dark() { 0.12 } else { 0.078 });
        column()
            .id("text")
            .relative()
            .min_w_0()
            .max_w_full()
            .group("message")
            .when(user, |d| {
                d.px(px(12.))
                    .py(px(8.))
                    .rounded(px(16.))
                    .bg(bubble)
                    .line_height(px(16.))
            })
            .when(!user, |d| d.w_full().line_height(px(18.)))
            .child(view)
            .child(hover)
            .context_menu(move |menu, _, _| {
                let copy = copy_menu.clone();
                let add = add_menu.clone();
                menu.item(PopupMenuItem::new("Copy").on_click(move |_, _, cx| copy(cx)))
                    .item(PopupMenuItem::new("Add to Chat").on_click(move |_, _, cx| add(cx)))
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
