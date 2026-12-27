mod fence;
mod links;
mod menu;
pub(crate) use fence::{code, code_block, fenced};
pub(crate) use menu::web_menu;

#[cfg(test)]
use crate::quote::readable;
use crate::{
    TranscriptPane, pictures,
    render::worked,
    rows::{Kind, Row},
};
use ::markdown::{ParseOptions, mdast::Node, to_mdast};
use desktop_ui::{Activate, column, icon, row};
use gpui::{App, Context, Entity, Overflow, SharedString, StyleRefinement, prelude::*, px, rems};
use gpui_base::{ElementExt, text as rich};
use gpui_component::{
    ActiveTheme,
    menu::ContextMenuExt,
    text::{RangeHighlight, RenderedText, TextViewState},
};
use gpui_kit_assets::IconName;
use std::{
    collections::HashMap,
    ops::Range,
    sync::{Arc, Weak},
    time::Duration,
};

const TEXT_HEIGHT: f32 = 16.;
const MESSAGE_ACTION_HEIGHT: f32 = 22.;

pub(crate) fn line_inset(pitch: f32) -> f32 {
    (pitch - TEXT_HEIGHT) / 2.
}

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
        row: &Row,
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
        let id = row.id.as_str();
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

        let mut highlights = self
            .links
            .highlights(row.kind == Kind::User, cx)
            .collect::<Vec<_>>();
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
        let style = rich::TextViewStyle::from_theme(&gpui_base::Theme::global(cx))
            .with_foreground(text)
            .with_link(self.links.native_color(cx))
            .with_selection(theme.selection)
            .with_paragraph_gap(rems(0.))
            .with_code_background(theme.muted)
            .with_code_block(block)
            .with_table(table)
            .with_table_head(
                StyleRefinement::default()
                    .bg(theme.table_head)
                    .text_color(theme.table_head_foreground),
            )
            .with_table_row_hover(theme.table_hover);
        if user {
            return style;
        }
        let metrics = desktop_ui::dimensions(cx).transcript;
        fence::style(style, cx)
            .with_paragraph_gap(rems(metrics.paragraph_gap / f32::from(theme.font_size)))
            .with_heading(move |level| {
                desktop_ui::typography::heading(level)
                    .text_color(text)
                    .pb(px(metrics.heading_gap))
            })
            .with_list_style(
                StyleRefinement::default()
                    .min_h(px(metrics.line_height))
                    .text_color(worked::secondary(cx))
                    .min_w(px(metrics.list_indent))
                    .pr(px(metrics.list_indent * 0.5)),
            )
            .with_strong(gpui::HighlightStyle {
                font_weight: Some(gpui::FontWeight::SEMIBOLD),
                ..Default::default()
            })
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

pub(crate) fn markdown_source(row: &Row, text: &str) -> String {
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
    copy_named(text, "Copy text", cx)
}

pub(crate) fn copy_named(
    text: SharedString,
    label: &'static str,
    cx: &App,
) -> impl IntoElement + use<> {
    row()
        .id("copy")
        .role(gpui::Role::Button)
        .aria_label(label)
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
        let pitch = desktop_ui::dimensions(cx).transcript.line_height;
        let bot = r.turn.bubble.as_ref();
        let bubble_text = bot.is_some_and(|bubble| !bubble.block(&r.kind));
        let full_width = !user && bot.is_none();
        let selection = self
            .selection
            .extent
            .as_ref()
            .and_then(|span| span.range(index));
        doc.highlight(r, selection, &mut self.search, &mut self.quote, cx);
        let badges = doc.links.badges(user, &state);
        let underline = doc.links.underline(&state);
        let thumbnails = self.media.thumbnails.clone();
        let turn = Arc::downgrade(&r.turn);
        let row_id = r.id.clone();
        let menu = menu::Message::new(r, cx);
        let links = menu.clone();
        let view = rich::TextView::new(&state)
            .when(crate::quote::badge::enabled(r), |v| {
                v.markdown_extensions(crate::quote::badge::extensions())
            })
            .selectable(true)
            .scrollable(false)
            .motion(stream_motion(r.turn.item.is_generating))
            .style(doc.style(user, cx))
            .code_block_actions(move |block, _, cx| {
                if user {
                    copy_button(block.code(), cx).into_any_element()
                } else {
                    desktop_media::document::code::Header::new(block.code(), block.lang())
                        .into_any_element()
                }
            })
            .table_actions(|table, _, cx| copy_button(table.markdown.clone().into(), cx))
            .image_source(move |uri| {
                let turn = turn.upgrade();
                let files = turn
                    .as_ref()
                    .map(|turn| turn.projection().files.as_slice())
                    .unwrap_or_default();
                pictures::markdown_image(&thumbnails, &row_id, uri.as_ref(), files)
            })
            .on_link_click(move |url, event, window, cx| links.click(url, event, window, cx));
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
        let timeline = r.timeline;
        let action_button = |id: &'static str| {
            row()
                .id(id)
                .when(timeline.is_some(), |button| {
                    button
                        .w(px(20.))
                        .h(px(worked::ACTION_HEIGHT))
                        .justify_center()
                })
                .when(timeline.is_none(), |button| button.p(px(4.)))
                .cursor_pointer()
                .hover(|s| s.text_color(cx.theme().foreground))
        };
        let hover = row()
            .when(self.selection.has_button(), |d| {
                d.keep_text_selection("message-actions")
            })
            .on_mouse_down(gpui::MouseButton::Left, |_, _, cx| cx.stop_propagation())
            .absolute()
            .when_some(timeline, |d, marks| {
                let (x, y) = marks.action_offset(r.depth);
                d.flex_col()
                    .left(px(x))
                    .top(px(y))
                    .invisible()
                    .group_hover("message", |style| style.visible())
            })
            .when(timeline.is_none(), |d| {
                d.bottom_0()
                    .when(user, |d| d.right_0())
                    .when(!user, |d| d.left_0())
                    .opacity(0.)
                    .group_hover("message", |style| style.opacity(1.))
            })
            .rounded(px(6.))
            .bg(cx.theme().background)
            .text_color(cx.theme().muted_foreground)
            .child(
                action_button("copy-message")
                    .role(gpui::Role::Button)
                    .aria_label("Copy message")
                    .child(icon(IconName::Copy, 12.))
                    .on_activate(move |_, window, cx| copy(false, window, cx)),
            )
            .when(can_quote, |buttons| {
                buttons.child(
                    action_button("quote-message")
                        .role(gpui::Role::Button)
                        .aria_label("Quote message")
                        .child(icon(IconName::MessageSquareQuote, 12.))
                        .on_activate(move |_, window, cx| add(true, window, cx)),
                )
            });
        let mouse_menu = menu.clone();
        let body = column()
            .min_w_0()
            .max_w_full()
            .when(user || bubble_text, |d| {
                desktop_ui::material::message_bubble(d, cx).line_height(px(if user {
                    TEXT_HEIGHT
                } else {
                    pitch
                }))
            })
            .when(full_width, |d| {
                d.w_full().line_height(px(pitch)).my(px(-line_inset(pitch)))
            })
            .child(view)
            .children(badges)
            .children(underline);
        column()
            .id("text")
            .relative()
            .min_w_0()
            .max_w_full()
            .when(full_width, |d| d.w_full())
            .when(timeline.is_none(), |d| {
                d.group("message")
                    .pb(px(MESSAGE_ACTION_HEIGHT))
                    .mb(px(-MESSAGE_ACTION_HEIGHT))
            })
            .child(body)
            .child(hover)
            .on_mouse_down(gpui::MouseButton::Right, |_, _, cx| cx.stop_propagation())
            .on_aux_click(move |event, window, cx| {
                if event.is_right_click() {
                    cx.stop_propagation();
                    mouse_menu.show(menu::Trigger::Pointer(event.position()), window, cx);
                }
            })
            .context_menu(move |popup, window, cx| {
                menu.build(popup, menu::Trigger::Keyboard, window, cx)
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
