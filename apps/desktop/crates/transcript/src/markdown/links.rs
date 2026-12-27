use crate::{TranscriptPane, render::MessageStyle};
use gpui::{
    App, Bounds, Context, Entity, Hsla, IntoElement, Pixels, Point, SharedString, Styled, Task,
    UnderlineStyle, Window, canvas, point, px,
};
use gpui_base::text::TextView;
use gpui_component::{
    ActiveTheme,
    text::{CaretAffinity, RangeHighlight, RenderedText, TextViewState},
};
use markdown::mdast::Node;
use std::{collections::HashMap, ops::Range, sync::Arc};

const INLINE_PARSE_LIMIT: usize = 4096;

#[derive(Default)]
pub(super) struct Links {
    labels: Labels,
    task: Option<Task<()>>,
    hovered: Option<SharedString>,
}

#[derive(Default)]
struct Labels {
    entries: Arc<[Label]>,
    highlights: Vec<Range<usize>>,
}

struct Label {
    source: Range<usize>,
    target: Arc<str>,
}

impl Label {
    fn quote(&self, user: bool) -> bool {
        user && self
            .target
            .strip_prefix(crate::quote::PREFIX)
            .is_some_and(|index| {
                !index.is_empty() && index.bytes().all(|byte| byte.is_ascii_digit())
            })
    }
}

impl Labels {
    fn covering(&self, range: Range<usize>) -> Option<&Label> {
        self.entries
            .iter()
            .find(|label| label.source.start <= range.start && range.end <= label.source.end)
    }
}

fn color(style: MessageStyle, cx: &App) -> Hsla {
    style.ink(if cx.theme().is_dark() {
        cx.theme().link
    } else {
        gpui::rgb(0x0068da).into()
    })
}

impl Links {
    pub(super) fn update(
        &mut self,
        id: &str,
        text: &RenderedText,
        cx: &mut Context<TranscriptPane>,
    ) {
        self.task = None;
        self.labels = Labels::default();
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

    pub(super) fn native_color(&self, style: MessageStyle, cx: &App) -> Hsla {
        if self.labels.highlights.is_empty() {
            color(style, cx)
        } else {
            gpui::transparent_black()
        }
    }

    pub(super) fn highlights(
        &self,
        style: MessageStyle,
        cx: &App,
    ) -> impl Iterator<Item = RangeHighlight> {
        let color = color(style, cx);
        let text = style.ink(cx.theme().foreground);
        self.labels
            .highlights
            .iter()
            .zip(self.labels.entries.iter())
            .map(move |(range, label)| {
                let ink = if label.quote(style.is_user()) {
                    text
                } else {
                    color
                };
                RangeHighlight::new(range.clone(), gpui::transparent_black()).with_foreground(ink)
            })
    }

    pub(super) fn badges(
        &self,
        style: MessageStyle,
        state: &Entity<TextViewState>,
    ) -> Option<impl IntoElement + use<>> {
        let user = style.is_user();
        if !user
            || self.labels.highlights.is_empty()
            || !self.labels.entries.iter().any(|label| label.quote(user))
        {
            return None;
        }
        let state = state.clone();
        let labels = self.labels.entries.clone();
        Some(
            canvas(
                |_, _, _| (),
                move |_, _, window, cx| {
                    let view = state.read(cx);
                    let tint = style.ink(desktop_ui::material::label(cx)).opacity(0.12);
                    for label in labels.iter().filter(|label| label.quote(user)) {
                        for line in label_lines(view, &label.source) {
                            let mut pill = line;
                            pill.origin.x -= px(1.);
                            pill.size.width += px(2.);
                            window.paint_quad(
                                gpui::fill(pill, tint).corner_radii(pill.size.height * 0.3),
                            );
                        }
                    }
                },
            )
            .absolute()
            .inset_0(),
        )
    }

    pub(super) fn target_at(&self, state: &TextViewState, position: Point<Pixels>) -> Option<&str> {
        let hit = state.source_offset_for_point(position)?;
        if let Some(atom) = hit.atom() {
            return Some(&self.labels.covering(atom)?.target);
        }
        let label = self.labels.covering(hit.offset()..hit.offset())?;
        label_lines(state, &label.source)
            .iter()
            .any(|bounds| bounds.contains(&position))
            .then_some(label.target.as_ref())
    }

    pub(super) fn selected_target(&self, state: &TextViewState) -> Option<&str> {
        let range = state.selected_source_range()?;
        Some(&self.labels.covering(range)?.target)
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
        style: MessageStyle,
        state: &Entity<TextViewState>,
    ) -> Option<impl IntoElement + use<>> {
        if self.hovered.is_none() || self.labels.highlights.is_empty() {
            return None;
        }
        let state = state.clone();
        let labels = self.labels.entries.clone();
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
                    paint_underline(view, &label.source, color(style, cx), window);
                },
            )
            .absolute()
            .inset_0(),
        )
    }
}

fn rendered_labels(text: &RenderedText) -> Labels {
    let (entries, native_color) = label_ranges(text.source());
    let highlights = if native_color {
        Vec::new()
    } else {
        entries
            .iter()
            .map(|label| text.range_for_source(label.source.clone()))
            .collect::<Option<Vec<_>>>()
            .unwrap_or_default()
    };
    Labels {
        entries: entries.into(),
        highlights,
    }
}

fn label_ranges(source: &str) -> (Vec<Label>, bool) {
    let mut ranges = Vec::new();
    let Some(root) = super::parse(source) else {
        return (ranges, true);
    };
    let mut definitions = HashMap::new();
    collect_definitions(&root, &mut definitions);
    let mut native_color = false;
    collect_labels(&root, &definitions, &mut ranges, &mut native_color);
    (ranges, native_color)
}

fn collect_definitions<'a>(node: &'a Node, definitions: &mut HashMap<&'a str, Arc<str>>) {
    if let Node::Definition(definition) = node {
        definitions
            .entry(definition.identifier.as_str())
            .or_insert_with(|| definition.url.as_str().into());
    }
    for child in node.children().into_iter().flatten() {
        collect_definitions(child, definitions);
    }
}

fn collect_labels(
    node: &Node,
    definitions: &HashMap<&str, Arc<str>>,
    ranges: &mut Vec<Label>,
    native_color: &mut bool,
) {
    match node {
        Node::ListItem(item) if item.checked == Some(true) => *native_color = true,
        Node::FootnoteReference(_) | Node::FootnoteDefinition(_) => *native_color = true,
        Node::Html(html)
            if html
                .value
                .get(..2)
                .is_some_and(|tag| tag.eq_ignore_ascii_case("<a")) =>
        {
            *native_color = true;
        }
        Node::Link(link) => return add_label(&link.children, link.url.as_str().into(), ranges),
        Node::LinkReference(reference) => {
            let Some(target) = definitions.get(reference.identifier.as_str()) else {
                *native_color = true;
                return;
            };
            return add_label(&reference.children, target.clone(), ranges);
        }
        _ => {}
    }
    for child in node.children().into_iter().flatten() {
        collect_labels(child, definitions, ranges, native_color);
    }
}

fn add_label(children: &[Node], target: Arc<str>, ranges: &mut Vec<Label>) {
    if let Some(start) = children.first().and_then(Node::position)
        && let Some(end) = children.last().and_then(Node::position)
    {
        ranges.push(Label {
            source: start.start.offset..end.end.offset,
            target,
        });
    }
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

    #[cfg(feature = "ui-frames")]
    #[test]
    fn mapped_quoted_text_and_links_stay_white_only_on_outgoing_bot_bubbles() {
        use gpui::AppContext as _;
        let app = gpui::TestAppContext::single();
        app.update(|cx| {
            gpui_component::init(cx);
            let source = "[Quoted](codevisor-quote:0) [Open](https://example.org)";
            let state = cx.new(|cx| TextViewState::markdown(source, cx));
            let text = state.read(cx).rendered_text();
            let links = Links {
                labels: rendered_labels(&text),
                ..Links::default()
            };
            let colors = |style| {
                links
                    .highlights(style, cx)
                    .map(|hit| hit.foreground().unwrap())
                    .collect::<Vec<_>>()
            };
            let link = Hsla::from(gpui::rgb(0x0068da));
            assert_eq!(colors(MessageStyle::BotOutgoing), [gpui::white(); 2]);
            assert_eq!(colors(MessageStyle::Prompt), [cx.theme().foreground, link]);
            assert_eq!(colors(MessageStyle::BotIncoming), [link; 2]);
        });
    }

    #[test]
    fn quote_badges_only_style_generated_user_links() {
        let source = crate::quote::prompt(
            r#"<codevisor-quote role="assistant" message="79E4D51C-FFC4-499E-AA84-7C76A899D81E">first</codevisor-quote> [fake](codevisor-quote:1)"#,
        );
        let (labels, _) = label_ranges(&source);
        assert_eq!(labels.len(), 1);
        assert!(labels[0].quote(true));
        assert!(!labels[0].quote(false));
        for url in [
            "https://example.org",
            "codevisor-quote:",
            "codevisor-quote:1x",
        ] {
            assert!(
                !Label {
                    target: url.into(),
                    source: 0..1
                }
                .quote(true)
            );
        }
    }

    #[test]
    fn link_labels_track_their_own_source_positions_and_exclude_code_and_destinations() {
        let source = "🦐 [Open line 3](Beta.txt#L3), [Open line 3](Other.txt) and [**café**][doc].\n\n`[example](fake)`\n\n[doc]: files.md";
        let (labels, _) = label_ranges(source);
        assert_eq!(
            labels
                .iter()
                .map(|label| &source[label.source.clone()])
                .collect::<Vec<_>>(),
            ["Open line 3", "Open line 3", "**café**"]
        );
        assert!(labels[0].source.end < labels[1].source.start);
        assert_eq!(labels[0].target.as_ref(), "Beta.txt#L3");
        assert_eq!(labels[1].target.as_ref(), "Other.txt");
        assert_eq!(labels[2].target.as_ref(), "files.md");
    }

    #[test]
    fn native_link_color_keeps_file_hits_available_in_mixed_markdown() {
        for suffix in [
            "- [x] Done",
            "Text[^1]\n\n[^1]: Note",
            "<a href=\"file.txt\">Other</a>",
        ] {
            let (labels, native_color) = label_ranges(&format!("{suffix}\n\n[File](file.txt)"));
            assert!(native_color);
            assert_eq!(labels.last().unwrap().target.as_ref(), "file.txt");
        }
    }

    #[test]
    fn point_and_selection_hits_use_the_containing_label_even_when_the_text_repeats() {
        let source = "[view](Beta.txt#L3) or [view][doc] [![Plot](data:image/png;base64,AA==)](codevisor-embedded:0)\n\n[doc]: Review.md";
        let labels = Labels {
            entries: label_ranges(source).0.into(),
            ..Labels::default()
        };
        let hit = |range| labels.covering(range).map(|label| label.target.as_ref());
        let first = source.find("view").unwrap();
        let second = source.rfind("view]").unwrap();
        assert_eq!(hit(first..first), Some("Beta.txt#L3"));
        assert_eq!(hit(second..second + 4), Some("Review.md"));
        assert_eq!(hit(first..second + 4), None);
        let gap = source.find(" or ").unwrap();
        assert_eq!(hit(gap..gap), None);
        let image = source.find("![Plot]").unwrap()..source.find("](codevisor").unwrap();
        assert_eq!(hit(image), Some("codevisor-embedded:0"));
    }
}
