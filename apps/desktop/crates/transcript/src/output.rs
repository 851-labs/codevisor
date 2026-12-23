use crate::{TranscriptPane, markdown};
use desktop_ui::{column, icon, muted, row};
use gpui::{AnyElement, Context, SharedString, div, prelude::*, px};
use gpui_component::{ActiveTheme, IconName};
use std::{ops::Range, sync::OnceLock};

const PAGE_BYTES: usize = 16 * 1024;
const PAGE_LINES: usize = 180;

/// Prepared on the feed task. Large terminal and diff outputs never present an
/// unbounded code block to the layout or syntax highlighter.
#[derive(Debug)]
pub(crate) struct Output {
    pub label: String,
    pub text: SharedString,
    language: String,
    pages: Vec<Page>,
}

#[derive(Debug)]
struct Page {
    range: Range<usize>,
    markdown: OnceLock<SharedString>,
}

impl Output {
    pub fn new(label: &str, text: String, language: &str) -> Self {
        let mut offset = 0;
        let pages = chunks(&text)
            .map(|chunk| {
                let start = offset;
                offset += chunk.len();
                Page {
                    range: start..offset,
                    markdown: OnceLock::new(),
                }
            })
            .collect();
        Self {
            label: label.into(),
            text: text.into(),
            language: language.into(),
            pages,
        }
    }

    fn page(&self, index: usize) -> SharedString {
        let page = &self.pages[index];
        page.markdown
            .get_or_init(|| {
                let chunk = &self.text[page.range.clone()];
                let ticks = chunk
                    .split(|c| c != '`')
                    .map(str::len)
                    .max()
                    .unwrap_or_default();
                let fence = "`".repeat((ticks + 1).max(3));
                let newline = if chunk.ends_with('\n') { "" } else { "\n" };
                format!("{fence}{}\n{chunk}{newline}{fence}", self.language).into()
            })
            .clone()
    }
}

fn chunks(mut text: &str) -> impl Iterator<Item = &str> {
    std::iter::from_fn(move || {
        if text.is_empty() {
            return None;
        }
        let limit = text.floor_char_boundary(PAGE_BYTES.min(text.len()));
        let end = text[..limit]
            .match_indices('\n')
            .nth(PAGE_LINES - 1)
            .map(|(i, _)| i + 1)
            .or_else(|| {
                (limit < text.len())
                    .then(|| text[..limit].rfind('\n').map(|i| i + 1))
                    .flatten()
            })
            .unwrap_or(limit);
        let (chunk, rest) = text.split_at(end);
        text = rest;
        Some(chunk)
    })
}

impl TranscriptPane {
    pub(crate) fn output(
        &self,
        id: String,
        output: &Output,
        live: bool,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let count = output.pages.len();
        let Some(last) = count.checked_sub(1) else {
            return div().into_any_element();
        };
        let current = self
            .output_pages
            .get(&id)
            .copied()
            .unwrap_or(if live { last } else { 0 })
            .min(last);
        let mut header = row()
            .gap(px(6.))
            .child(muted(output.label.clone(), cx).text_size(px(11.)));
        if count > 1 {
            header = header
                .child(div().flex_1())
                .child(muted(format!("{} of {count}", current + 1), cx).text_size(px(11.)));
            for (index, target, image) in [
                (0, current.saturating_sub(1), IconName::ChevronLeft),
                (1, (current + 1).min(last), IconName::ChevronRight),
            ] {
                let key = id.clone();
                header = header.child(
                    row()
                        .id(("page", index as usize))
                        .p(px(3.))
                        .rounded(px(4.))
                        .cursor_pointer()
                        .when(current == target, |s| s.opacity(0.35))
                        .hover(|s| s.bg(cx.theme().accent))
                        .child(icon(image, 12.))
                        .on_click(cx.listener(move |pane, _, _, cx| {
                            pane.output_pages.insert(key.clone(), target);
                            pane.list.remeasure();
                            cx.notify();
                        })),
                );
            }
            header = header.child(markdown::copy_button(output.text.clone(), cx));
        }
        column()
            .id(id.clone())
            .min_w_0()
            .w_full()
            .gap(px(4.))
            .text_size(px(12.))
            .child(header)
            .child(markdown::code(output.page(current), id))
            .into_any_element()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_requested_pages_are_fenced_without_inserting_a_blank_line() {
        let source = format!(
            "{}🦐```",
            "a
"
            .repeat(PAGE_LINES)
        );
        let output = Output::new("Output", source.clone(), "rs");
        assert_eq!(output.pages.len(), 2);
        assert!(
            output
                .pages
                .iter()
                .all(|page| page.markdown.get().is_none())
        );
        assert_eq!(
            output.page(1),
            "````rs
🦐```
````"
        );
        assert!(output.pages[0].markdown.get().is_none());
        assert!(output.page(0).ends_with(
            "a
a
```"
        ));
        assert_eq!(output.text.as_ref(), source);
    }

    #[test]
    fn long_lines_and_unicode_round_trip_across_page_boundaries() {
        let source = format!(
            "{}\n{}\n{}",
            "🦐".repeat(6200),
            "abc\n".repeat(510),
            "```rust\ncode"
        );
        let pages = chunks(&source).collect::<Vec<_>>();
        assert!(pages.len() >= 4);
        assert!(
            pages
                .iter()
                .all(|s| s.len() <= PAGE_BYTES && s.lines().count() <= PAGE_LINES)
        );
        assert_eq!(pages.concat(), source);
        let rendered = Output::new("Output", "echo ```".into(), "bash");
        assert!(rendered.page(0).starts_with("````bash"));
    }
}
