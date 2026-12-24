mod links;
mod menu;

#[cfg(test)]
use crate::quote::readable;
use crate::{
    TranscriptPane, pictures,
    rows::{Kind, Row},
};
use ::markdown::{ParseOptions, mdast::Node, to_mdast};
use desktop_ui::{column, icon, row};
use gpui::{App, Context, Entity, Overflow, SharedString, StyleRefinement, prelude::*, px, rems};
use gpui_base::{ElementExt, text as rich};
use gpui_component::{
    ActiveTheme,
    menu::{ContextMenuExt, PopupMenuItem},
    text::{RangeHighlight, RenderedText, TextView, TextViewState, TextViewStyle},
};
use gpui_kit_assets::IconName;
use std::{
    collections::HashMap,
    ops::Range,
    sync::{Arc, Weak},
    time::Duration,
};

const TEXT_HEIGHT: f32 = 16.;
const MARKDOWN_LINE_HEIGHT: f32 = 20.;

pub(crate) fn parse(source: &str) -> Option<Node> {
    std::panic::catch_unwind(|| to_mdast(source, &ParseOptions::gfm()))
        .ok()?
        .ok()
}

#[derive(Default)]
pub(crate) struct Documents {
    cache: HashMap<String, Document>,
    used: u64,
}

struct Document {
    state: Entity<TextViewState>,
    turn: Weak<crate::model::Turn>,
    used: u64,
    generation: Option<Highlights>,
    rendered: Option<RenderedText>,
    links: links::Links,
}

#[derive(PartialEq)]
struct Highlights {
    search: u64,
    selection: Option<Range<usize>>,
    quote: Option<Range<usize>>,
    dark: bool,
}

impl Documents {
    pub fn focused<'a>(&self, window: &gpui::Window, cx: &'a App) -> Option<&'a TextViewState> {
        self.cache
            .values()
            .map(|doc| doc.state.read(cx))
            .find(|state| state.focus_handle().is_focused(window))
    }

    pub fn get<'a>(&self, id: &str, cx: &'a App) -> Option<&'a TextViewState> {
        Some(self.cache.get(id)?.state.read(cx))
    }

    pub fn is_selected(&self, id: &str, cx: &App) -> bool {
        self.cache
            .get(id)
            .is_some_and(|doc| !doc.state.read(cx).selected_text().is_empty())
    }

    pub fn rendered(
        &mut self,
        row: &Row,
        cx: &mut Context<TranscriptPane>,
    ) -> Option<RenderedText> {
        let state = self.state(row, cx).state.read(cx);
        (!state.is_parsing()).then(|| state.rendered_text())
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
            cx.observe(&state, move |pane, state, cx| {
                if pane.quote.awaiting(&id) && !state.read(cx).is_parsing() {
                    pane.continue_reveal(cx);
                }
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
                rendered: None,
                links: links::Links::default(),
            }
        });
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

impl Document {
    fn highlight(
        &mut self,
        id: &str,
        selection: Option<Range<usize>>,
        search: &mut crate::search::Search,
        quote: &mut crate::quote::Reveal,
        cx: &mut Context<TranscriptPane>,
    ) {
        let state = self.state.read(cx);
        if state.is_parsing() {
            return;
        }
        let rendered = state.rendered_text();
        let (range, scroll) = quote.highlight(id, &rendered);
        let generation = Highlights {
            search: search.generation,
            selection: selection.clone(),
            quote: range.clone(),
            dark: cx.theme().is_dark(),
        };
        if self.rendered.as_ref() != Some(&rendered) {
            self.links.update(id, &rendered, cx);
            self.rendered = Some(rendered.clone());
        } else if !scroll && self.generation.as_ref() == Some(&generation) {
            return;
        }
        self.generation = Some(generation);

        let mut highlights = self.links.highlights(cx).collect::<Vec<_>>();
        let mut reveal = None;
        if search.results.count > 0 {
            for (range, active) in search.results.highlights(id, rendered.as_str()) {
                if active && search.take_reveal() {
                    reveal = Some(range.clone());
                }
                highlights.push(RangeHighlight::new(
                    range,
                    crate::search::match_color(active, cx),
                ));
            }
        }
        if let Some(range) = range {
            if scroll {
                reveal = Some(range.clone());
            }
            highlights.push(RangeHighlight::new(range, cx.theme().primary.opacity(0.28)));
        }
        if let Some(range) = selection {
            let text = rendered.as_str();
            let range = text.floor_char_boundary(range.start)..text.floor_char_boundary(range.end);
            if !range.is_empty() {
                highlights.push(RangeHighlight::new(range, cx.theme().selection));
            }
        }
        self.state.update(cx, |state, cx| {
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

    fn style(&self, user: bool, cx: &App) -> rich::TextViewStyle {
        let theme = cx.theme();
        let block = StyleRefinement::default().rounded(theme.radius);
        let mut table = block.clone();
        table.overflow.x = Some(Overflow::Scroll);
        let text = if user && !theme.is_dark() {
            gpui::rgb(0x242424).into()
        } else {
            theme.foreground
        };
        rich::TextViewStyle::from_theme(&gpui_base::Theme::global(cx))
            .with_foreground(text)
            .with_link(self.links.native_color(cx))
            .with_selection(theme.selection)
            .with_paragraph_gap(rems(if user { 0. } else { 1. }))
            .with_code_background(theme.muted)
            .with_code_block(block)
            .with_table(table)
            .with_table_head(
                StyleRefinement::default()
                    .bg(theme.table_head)
                    .text_color(theme.table_head_foreground),
            )
            .with_table_row_hover(theme.table_hover)
    }
}

fn stream_motion(streaming: bool) -> rich::TextViewMotion {
    let motion = rich::TextViewMotion::default();
    if !streaming {
        return motion;
    }
    motion
        .with_stream_fade(Duration::from_millis(280))
        .with_stream_fade_stagger(Duration::from_millis(10))
        .with_stream_fade_easing(gpui_base::Easing::EaseOut)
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
            crate::media::copy_text(text.to_string(), cx);
        })
}

pub(crate) fn fenced(chunk: &str, language: &str) -> SharedString {
    let ticks = chunk
        .split(|c| c != '`')
        .map(str::len)
        .max()
        .unwrap_or_default();
    let fence = "`".repeat((ticks + 1).max(3));
    let newline = if chunk.ends_with('\n') { "" } else { "\n" };
    format!("{fence}{language}\n{chunk}{newline}{fence}").into()
}

pub(crate) fn code(source: SharedString, id: String) -> TextView {
    code_block(source, id, 360.)
}

pub(crate) fn code_block(source: SharedString, id: String, height: f32) -> TextView {
    let mut style = StyleRefinement::default().max_h(px(height));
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
        let bot = r.turn.bubble.as_ref();
        let bubble_text = bot.is_some_and(|bubble| !bubble.block(&r.kind));
        let full_width = !user && bot.is_none();
        let selection = self
            .selection
            .extent
            .as_ref()
            .and_then(|span| span.range(index));
        doc.highlight(&r.id, selection, &mut self.search, &mut self.quote, cx);
        let underline = doc.links.underline(&state);
        let thumbnails = self.media.thumbnails.clone();
        let turn = Arc::downgrade(&r.turn);
        let source = turn.clone();
        let row_id = r.id.clone();
        let link_row = row_id.clone();
        let weak = cx.weak_entity();
        let view = rich::TextView::new(&state)
            .selectable(true)
            .scrollable(false)
            .motion(stream_motion(r.turn.item.is_generating))
            .style(doc.style(user, cx))
            .code_block_actions(|block, _, cx| copy_button(block.code(), cx))
            .table_actions(|table, _, cx| copy_button(table.markdown.clone().into(), cx))
            .image_source(move |uri| {
                let turn = turn.upgrade();
                let files = turn
                    .as_ref()
                    .map(|turn| turn.projection().files.as_slice())
                    .unwrap_or_default();
                pictures::markdown_image(&thumbnails, &row_id, uri.as_ref(), files)
            })
            .on_link_click(move |url, _, window, cx| {
                let _ = weak.update(cx, |pane, cx| {
                    if pane.selection.anchor.is_some() && pane.selection.extent.is_some() {
                        return;
                    }
                    if user && url.starts_with(crate::quote::PREFIX) {
                        if let Some(turn) = source.upgrade()
                            && let Some(markup) = crate::quote::linked_markup(&turn.item.text, url)
                        {
                            pane.reveal_quote(markup, cx);
                        }
                    } else {
                        pane.open_link(&link_row, url, window, cx);
                    }
                });
            });
        let view = doc.links.track_hover(view, &r.id, cx);
        let weak = cx.weak_entity();
        let message = r.clone();
        let action = move |add, window: &mut gpui::Window, cx: &mut App| {
            let _ = weak.update(cx, |pane, cx| {
                let target = pane.action_target(index, &message, window, cx);
                pane.message_action(&target, add, window, cx);
            });
        };
        let copy = action.clone();
        let add = action;
        let can_quote = self.interactive();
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
            .when(can_quote, |buttons| {
                buttons.child(
                    row()
                        .id("quote-message")
                        .p(px(4.))
                        .cursor_pointer()
                        .hover(|s| s.text_color(cx.theme().foreground))
                        .child(icon(IconName::MessageSquareQuote, 12.))
                        .on_click(move |_, window, cx| add(true, window, cx)),
                )
            });
        let bubble = cx
            .theme()
            .foreground
            .opacity(if cx.theme().is_dark() { 0.12 } else { 0.078 });
        let message = r.clone();
        let weak = cx.weak_entity();
        let body = column()
            .min_w_0()
            .max_w_full()
            .when(user || bubble_text, |d| {
                d.px(px(12.))
                    .py(px(8.))
                    .rounded(px(16.))
                    .bg(bubble)
                    .line_height(px(if user {
                        TEXT_HEIGHT
                    } else {
                        MARKDOWN_LINE_HEIGHT
                    }))
            })
            .when(full_width, |d| {
                d.w_full()
                    .line_height(px(MARKDOWN_LINE_HEIGHT))
                    .my(px((TEXT_HEIGHT - MARKDOWN_LINE_HEIGHT) / 2.))
            })
            .child(view)
            .children(underline);
        column()
            .id("text")
            .relative()
            .min_w_0()
            .max_w_full()
            .when(full_width, |d| d.w_full())
            .group("message")
            .pb(px(22.))
            .mb(px(-22.))
            .child(body)
            .child(hover)
            .context_menu(move |menu, window, cx| {
                if let Some(pane) = weak.upgrade()
                    && let Some(doc) = pane.read(cx).documents.cache.get(&message.id)
                    && let Some(target) = doc.links.hovered.as_deref()
                    && let Some(url) = menu::web_address(target)
                {
                    let in_app = (!pane.read(cx).client.is_runner()).then_some(&weak);
                    return menu::web_links(menu, in_app, url);
                }
                let Ok(target) = weak.update(cx, |pane, cx| {
                    pane.action_target(index, &message, window, cx)
                }) else {
                    return menu;
                };
                let weak = weak.clone();
                let action = move |add, window: &mut gpui::Window, cx: &mut App| {
                    let _ =
                        weak.update(cx, |pane, cx| pane.message_action(&target, add, window, cx));
                };
                let copy = action.clone();
                menu.item(
                    PopupMenuItem::new("Copy")
                        .on_click(move |_, window, cx| copy(false, window, cx)),
                )
                .when(can_quote, |menu| {
                    menu.item(
                        PopupMenuItem::new("Add to Chat")
                            .on_click(move |_, window, cx| action(true, window, cx)),
                    )
                })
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
