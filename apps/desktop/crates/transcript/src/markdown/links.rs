use crate::TranscriptPane;
use gpui::{
    App, Bounds, Context, Entity, Hsla, IntoElement, Pixels, SharedString, Styled, Task,
    UnderlineStyle, Window, canvas, point, px,
};
use gpui_base::text::TextView;
use gpui_component::{
    ActiveTheme,
    text::{CaretAffinity, RangeHighlight, RenderedText, TextViewState},
};
use markdown::mdast::Node;
use std::{ops::Range, sync::Arc};

const INLINE_PARSE_LIMIT: usize = 4096;

#[derive(Default)]
pub(super) struct Links {
    labels: Arc<[Label]>,
    task: Option<Task<()>>,
    pub(super) hovered: Option<SharedString>,
}

struct Label {
    source: Range<usize>,
    rendered: Range<usize>,
}

fn color(cx: &App) -> Hsla {
    if cx.theme().is_dark() {
        cx.theme().link
    } else {
        gpui::rgb(0x0068da).into()
    }
}

impl Links {
    pub(super) fn update(
        &mut self,
        id: &str,
        text: &RenderedText,
        cx: &mut Context<TranscriptPane>,
    ) {
        self.task = None;
        self.labels = Arc::default();
        let source = text.source();
        if !(source.contains([']', '@', '<']) || source.contains("://") || source.contains("www."))
        {
            return;
        }
        if source.len() <= INLINE_PARSE_LIMIT {
            self.labels = rendered_labels(text);
            return;
        }
        let snapshot = text.clone();
        let id = id.to_owned();
        self.task = Some(desktop_ui::run(
            cx,
            async move {
                let labels = rendered_labels(&snapshot);
                Ok((snapshot, labels))
            },
            move |pane, result, _| {
                if let Ok((snapshot, labels)) = result
                    && let Some(doc) = pane.documents.cache.get_mut(&id)
                    && doc.rendered.as_ref() == Some(&snapshot)
                {
                    doc.links.task = None;
                    doc.links.labels = labels;
                    doc.generation = None;
                }
            },
        ));
    }

    pub(super) fn native_color(&self, cx: &App) -> Hsla {
        if self.labels.is_empty() {
            color(cx)
        } else {
            gpui::transparent_black()
        }
    }

    pub(super) fn highlights(&self, cx: &App) -> impl Iterator<Item = RangeHighlight> {
        let color = color(cx);
        self.labels.iter().map(move |label| {
            RangeHighlight::new(label.rendered.clone(), gpui::transparent_black())
                .with_foreground(color)
        })
    }

    pub(super) fn track_hover(
        &self,
        view: TextView,
        id: &str,
        cx: &Context<TranscriptPane>,
    ) -> TextView {
        let owner = cx.weak_entity();
        let id = id.to_owned();
        view.on_link_hover(move |url, _, cx| {
            let _ = owner.update(cx, |pane, cx| {
                if let Some(doc) = pane.documents.cache.get_mut(&id)
                    && doc.links.hovered.as_ref() != url
                {
                    doc.links.hovered = url.cloned();
                    cx.notify();
                }
            });
        })
    }

    pub(super) fn underline(
        &self,
        state: &Entity<TextViewState>,
    ) -> Option<impl IntoElement + use<>> {
        if self.hovered.is_none() || self.labels.is_empty() {
            return None;
        }
        let state = state.clone();
        let labels = self.labels.clone();
        Some(
            canvas(
                |_, _, _| (),
                move |_, _, window, cx| {
                    let view = state.read(cx);
                    let Some(hit) = view.source_offset_for_point(window.mouse_position()) else {
                        return;
                    };
                    let Some(label) = labels.iter().find(|label| {
                        label.source.start <= hit.offset() && hit.offset() <= label.source.end
                    }) else {
                        return;
                    };
                    paint_underline(view, &label.source, color(cx), window);
                },
            )
            .absolute()
            .inset_0(),
        )
    }
}

fn rendered_labels(text: &RenderedText) -> Arc<[Label]> {
    label_ranges(text.source())
        .into_iter()
        .map(|source| {
            let rendered = text.range_for_source(source.clone())?;
            Some(Label { source, rendered })
        })
        .collect::<Option<_>>()
        .unwrap_or_default()
}

fn label_ranges(source: &str) -> Vec<Range<usize>> {
    let mut ranges = Vec::new();
    if let Some(root) = super::parse(source)
        && collect_labels(&root, &mut ranges)
    {
        return ranges;
    }
    Vec::new()
}

fn collect_labels(node: &Node, ranges: &mut Vec<Range<usize>>) -> bool {
    match node {
        Node::ListItem(item) if item.checked == Some(true) => return false,
        Node::FootnoteReference(_) | Node::FootnoteDefinition(_) => return false,
        Node::Html(html)
            if html
                .value
                .get(..2)
                .is_some_and(|tag| tag.eq_ignore_ascii_case("<a")) =>
        {
            return false;
        }
        Node::Link(_) | Node::LinkReference(_) => {
            if let Some(children) = node.children()
                && let Some(start) = children.first().and_then(Node::position)
                && let Some(end) = children.last().and_then(Node::position)
            {
                ranges.push(start.start.offset..end.end.offset);
            }
            return true;
        }
        _ => {}
    }
    node.children()
        .into_iter()
        .flatten()
        .all(|child| collect_labels(child, ranges))
}

fn paint_underline(view: &TextViewState, range: &Range<usize>, color: Hsla, window: &mut Window) {
    let text = window.text_style();
    let size = text.font_size.to_pixels(window.rem_size());
    let font = window.text_system().resolve_font(&text.font());
    let ascent = window.text_system().ascent(font, size);
    let descent = window.text_system().descent(font, size);
    let style = UnderlineStyle {
        color: Some(color),
        thickness: px(1.),
        ..Default::default()
    };
    for line in label_lines(view, range) {
        let y = line.top() + gpui::underline_y_offset(line.size.height, ascent, descent);
        window.paint_underline(point(line.left(), y), line.size.width, &style);
    }
}

fn label_lines(view: &TextViewState, range: &Range<usize>) -> Vec<Bounds<Pixels>> {
    let start = view.bounds_for_source_offset(range.start, CaretAffinity::Downstream);
    let end = view.bounds_for_source_offset(range.end, CaretAffinity::Upstream);
    if let (Some(start), Some(end)) = (start, end)
        && start.top() == end.top()
    {
        return vec![start.union(&end)];
    }
    let mut lines: Vec<Bounds<Pixels>> = Vec::new();
    let text = view.rendered_text();
    let Some(label) = text.source().get(range.clone()) else {
        return lines;
    };
    for (index, ch) in label.char_indices() {
        let offset = range.start + index;
        let Some(left) = view.bounds_for_source_offset(offset, CaretAffinity::Downstream) else {
            continue;
        };
        let Some(right) =
            view.bounds_for_source_offset(offset + ch.len_utf8(), CaretAffinity::Upstream)
        else {
            continue;
        };
        if left.top() != right.top() {
            continue;
        }
        let cell = left.union(&right);
        if let Some(last) = lines.last_mut()
            && last.top() == cell.top()
        {
            *last = last.union(&cell);
        } else {
            lines.push(cell);
        }
    }
    lines
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn link_labels_track_their_own_source_positions_and_exclude_code_and_destinations() {
        let source = "🦐 [Open line 3](Beta.txt#L3), [Open line 3](Other.txt) and [**café**][doc].\n\n`[example](fake)`\n\n[doc]: files.md";
        let labels = label_ranges(source);
        assert_eq!(
            labels
                .iter()
                .map(|range| &source[range.clone()])
                .collect::<Vec<_>>(),
            ["Open line 3", "Open line 3", "**café**"]
        );
        assert!(labels[0].end < labels[1].start);
    }

    #[test]
    fn keep_native_link_color_when_the_renderer_also_uses_it_for_other_content() {
        for suffix in [
            "- [x] Done",
            "Text[^1]\n\n[^1]: Note",
            "<a href=\"file.txt\">Other</a>",
        ] {
            assert!(label_ranges(&format!("[File](file.txt)\n\n{suffix}")).is_empty());
        }
    }
}
