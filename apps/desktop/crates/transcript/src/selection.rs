use crate::{
    TranscriptEvent, TranscriptPane,
    drag::{Endpoint, Extent},
    find_index::plain_text,
    markdown::quote,
    quote::readable,
    rows::{Kind, Line, Row},
};
use desktop_ui::{icon, row};
use gpui::{
    App, ClipboardItem, Context, Focusable, MouseButton, Pixels, Point, Window, prelude::*, px,
};
use gpui_base::{ElementExt, TextSelection};
use gpui_component::{
    ActiveTheme,
    input::{Copy, SelectAll},
};
use gpui_kit_assets::IconName;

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

// The menu may receive a click outside the transcript. Resolve what it
// acts on at menu-open time, before that click clears the live selection.
#[derive(Clone)]
pub(crate) enum Target {
    Rows(Extent),
    Message(Excerpt),
}

#[derive(Clone)]
pub(crate) struct Excerpt {
    role: String,
    message: String,
    text: String,
}

impl Excerpt {
    fn new(row: &Row, text: String) -> Self {
        let item = &row.turn.item;
        let id = if row.kind == Kind::User {
            item.message_id.as_ref().unwrap_or(&item.id)
        } else {
            &item.id
        };
        Self {
            role: item.role.clone(),
            message: id.to_ascii_uppercase(),
            text,
        }
    }

    pub fn copy(&self, cx: &mut App) {
        cx.write_to_clipboard(ClipboardItem::new_string(self.text.clone()));
    }

    pub fn add(&self, cx: &mut Context<TranscriptPane>) {
        cx.emit(TranscriptEvent::Quote(quote(
            &self.role,
            &self.message,
            &self.text,
        )));
    }
}

fn transcript_text(lines: &[Line], extent: &Extent) -> Option<Excerpt> {
    let mut text = String::new();
    let mut first = None;
    for (index, line) in lines.iter().enumerate() {
        if extent.range(index).is_none() {
            continue;
        }
        let Some(row) = line.message() else { continue };
        let Some(source) = row.text() else { continue };
        let plain;
        let part = if let Some(selected) = extent.endpoint_text(index) {
            selected
        } else {
            plain = match row.kind {
                Kind::User => readable(source),
                Kind::Fragment(..) | Kind::Plan | Kind::Block(_) if row.tool().is_none() => {
                    plain_text(source)
                }
                _ => continue,
            };
            plain.trim_matches('\n')
        };
        if part.is_empty() {
            continue;
        }
        first.get_or_insert(row);
        if !text.is_empty() {
            text.push_str("\n\n");
        }
        text.push_str(part);
    }
    Some(Excerpt::new(first?, text))
}

impl TranscriptPane {
    fn find_focused(&self, window: &Window, cx: &App) -> bool {
        self.search.open
            && self
                .search
                .input
                .read(cx)
                .focus_handle(cx)
                .is_focused(window)
    }

    pub(crate) fn select_transcript(
        &mut self,
        _: &SelectAll,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.question_focused(window, cx)
            || self.find_focused(window, cx)
            || self.media.viewer.is_some()
        {
            return;
        }
        TextSelection::clear(window, cx);
        window.focus(&self.focus, cx);
        self.selection = Selection {
            extent: Some(Extent::All),
            ..Default::default()
        };
        self.selection.button = Some(gpui::point(px(12.), px(12.)));
        cx.stop_propagation();
        cx.notify();
    }

    pub(crate) fn copy_selection(&mut self, _: &Copy, window: &mut Window, cx: &mut Context<Self>) {
        if self.question_focused(window, cx) || self.find_focused(window, cx) {
            return;
        }
        if let Some(viewer) = &self.media.viewer {
            if viewer.is_document() {
                return;
            }
            self.copy_preview(cx);
        } else if let Some(extent) = &self.selection.extent {
            self.use_extent(extent.clone(), false, cx);
        } else {
            let text = TextSelection::selected_text(window, cx);
            if text.is_empty() {
                return;
            }
            cx.write_to_clipboard(ClipboardItem::new_string(text));
        }
        cx.stop_propagation();
    }

    // Include unmounted messages without creating views or parsing the entire
    // transcript on the UI thread.
    fn use_extent(&self, mut extent: Extent, add: bool, cx: &mut Context<Self>) {
        if !extent.remap(&self.rows) {
            return;
        }
        let lines = self.rows.clone();
        desktop_ui::run(
            cx,
            async move { Ok(transcript_text(&lines, &extent)) },
            move |_, result, cx| {
                if let Ok(Some(selection)) = result {
                    if add {
                        selection.add(cx);
                    } else {
                        selection.copy(cx);
                    }
                }
            },
        )
        .detach();
    }

    pub(crate) fn reset_selection(&mut self, cx: &mut Context<Self>) {
        if self.selection.extent.is_some()
            || self.selection.anchor.is_some()
            || self.selection.button.is_some()
        {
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
            cx.notify();
        }
        cx.on_next_frame(window, move |pane, window, cx| {
            if matches!(pane.selection.extent, Some(Extent::All)) || pane.selection.anchor.is_some()
            {
                return;
            }
            if pane.selection.extent.is_none()
                && (!TextSelection::has_selection(window, cx) || pane.first_selected(cx).is_none())
            {
                return;
            }
            let bounds = pane.list.viewport_bounds();
            let x = (position.x - bounds.origin.x - px(60.))
                .min(bounds.size.width - px(140.))
                .max(px(0.));
            let y = (position.y.min(bounds.bottom()) - bounds.origin.y - px(48.)).max(px(0.));
            pane.selection.button = Some(gpui::point(x, y));
            cx.notify();
        });
    }

    fn first_selected(&self, cx: &App) -> Option<&Row> {
        self.rows
            .iter()
            .filter_map(Line::message)
            .find(|r| self.documents.is_selected(&r.id, cx))
    }

    pub(crate) fn action_target(
        &self,
        index: usize,
        row: &Row,
        window: &mut Window,
        cx: &mut App,
    ) -> Target {
        if let Some(extent) = &self.selection.extent
            && extent.range(index).is_some()
        {
            return Target::Rows(extent.clone());
        }
        if self.documents.is_selected(&row.id, cx) {
            let text = TextSelection::selected_text(window, cx);
            if !text.is_empty() {
                return Target::Message(Excerpt::new(self.first_selected(cx).unwrap_or(row), text));
            }
        }
        let source = match &row.kind {
            Kind::Fragment(..) => row.turn.response().map(|(_, m)| m.text.as_str()),
            _ => row.text(),
        }
        .unwrap_or_default();
        let text = if row.kind == Kind::User {
            readable(source)
        } else {
            source.to_owned()
        };
        Target::Message(Excerpt::new(row, text))
    }

    pub(crate) fn message_action(&self, target: &Target, add: bool, cx: &mut Context<Self>) {
        match target {
            Target::Rows(extent) => self.use_extent(extent.clone(), add, cx),
            Target::Message(excerpt) if add => excerpt.add(cx),
            Target::Message(excerpt) => excerpt.copy(cx),
        }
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
                .px(px(12.))
                .py(px(6.))
                .gap(px(6.))
                .rounded_full()
                .shadow_sm()
                .bg(cx.theme().background)
                .cursor_pointer()
                .occlude()
                .child(icon(IconName::MessageSquareQuote, 13.))
                .child("Add to Chat")
                .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                .on_click(cx.listener(|pane, _, window, cx| {
                    if let Some(extent) = &pane.selection.extent {
                        pane.use_extent(extent.clone(), true, cx);
                    } else if let Some(row) = pane.first_selected(cx) {
                        let text = TextSelection::selected_text(window, cx);
                        if !text.is_empty() {
                            Excerpt::new(row, text).add(cx);
                        }
                    }
                    TextSelection::clear(window, cx);
                    pane.reset_selection(cx);
                })),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        model::History,
        rows::{Disclosure, timeline},
        tests::{assistant, page},
    };
    use serde_json::json;

    #[test]
    fn reverse_drag_keeps_unicode_endpoints_and_remaps_after_history_prepend() {
        let mut history = History::default();
        let replies = (1..=102)
            .map(|index| {
                let mut item = assistant(&format!("m{index}"), index);
                item["text"] = format!("**Reply {index}**").into();
                item["isGenerating"] = false.into();
                item
            })
            .collect();
        history.snapshot(page(replies, 0, Some("older")));
        let lines = timeline(&history, &Disclosure::default());
        let endpoint = |source: &str, offset, text: &str| {
            let index = lines
                .iter()
                .position(|line| line.message().is_some_and(|r| r.text() == Some(source)))
                .unwrap();
            Endpoint::new(index, lines[index].id(), offset, text)
        };
        let mut span = Extent::between(
            endpoint("**Reply 102**", "end🦐".len(), "end🦐 extra\n"),
            endpoint("**Reply 1**", 5, "skip 🦐start\n"),
        );
        let selected = transcript_text(&lines, &span).unwrap();
        assert_eq!(selected.message, "M1");
        assert!(selected.text.starts_with("🦐start\n\nReply 2\n\nReply 3"));
        assert!(selected.text.ends_with("Reply 101\n\nend🦐"));
        assert_eq!(selected.text.split("\n\n").count(), 102);
        history.prepend(page(
            vec![json!({
                "id":"u","sequence":0,"text":"outside","role":"user","revision":1,
                "hasDetails":false,"isGenerating":false
            })],
            0,
            Some("more"),
        ));
        let next = timeline(&history, &Disclosure::default());
        assert!(span.remap(&next));
        assert_eq!(transcript_text(&next, &span).unwrap().text, selected.text);
        assert!(!span.remap(&next[0..1]));
    }

    #[test]
    fn dragging_back_into_the_anchor_row_copies_only_the_selected_characters() {
        let hit = |offset| Endpoint::new(3, "m", offset, "x🦐word");
        let span = Extent::between(hit(5), hit(1));
        assert_eq!(span.endpoint_text(3), Some("🦐"));
        assert!(span.range(2).is_none());
        assert!(span.range(4).is_none());
        assert!(Extent::between(hit(5), hit(5)).range(3).is_none());
    }

    #[test]
    fn projected_selection_keeps_table_columns_markers_and_block_boundaries() {
        let text = "### Summary

| Name | Preview | Count |
| --- | --- | --- |
| [Docs](https://example.org) | ![🦐][shot] | 4 |
| Other | | 2 |

- [x] done
- [ ] pending
  - next

3. last

[shot]: https://example.org/shot.png";
        assert_eq!(
            plain_text(text),
            "Summary

Name	Preview	Count
Docs	🦐	4
Other		2

☑	done

☐	pending

◦	next

3.	last"
        );
    }

    #[test]
    fn select_all_includes_unmounted_replies_and_anchors_at_first_user_message() {
        let mut items = vec![
            json!({"id":"u","role":"user","sequence":0,"revision":1,"messageId":"message-a","text":"**literal** <codevisor-quote role=\"assistant\" message=\"abc\">prior</codevisor-quote>","hasDetails":false,"isGenerating":false}),
        ];
        for i in 1..=120 {
            let mut reply = assistant(&format!("a{i}"), i);
            reply["text"] = format!("**Result {i}** [docs](https://example.org) 🦐").into();
            reply["isGenerating"] = false.into();
            items.push(reply);
        }
        let mut history = History::default();
        history.snapshot(page(items, 0, None));
        let rows = timeline(&history, &Disclosure::default());
        let selection = transcript_text(&rows, &Extent::All).unwrap();
        assert_eq!(selection.message, "MESSAGE-A");
        assert_eq!(selection.role, "user");
        assert!(
            selection
                .text
                .starts_with("**literal** “prior”\n\nResult 1 docs 🦐\n\nResult 2 docs 🦐")
        );
        assert!(selection.text.ends_with("Result 120 docs 🦐"));
        assert_eq!(selection.text.split("\n\n").count(), 121);
    }
}
