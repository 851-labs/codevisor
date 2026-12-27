mod links;

use super::{Source, language};
use gpui::{App, AppContext, Context, Task};
use gpui_component::{
    ActiveTheme,
    input::{Rope, TextDecoration, TextDecorationCollection},
};
use std::{ops::Range, time::Duration};

const INLINE_LIMIT: usize = 4096;
const PARSE_LIMIT: usize = 512 * 1024;

#[derive(Default)]
pub(super) struct Syntax {
    captions: Vec<Range<usize>>,
    decorations: Option<TextDecorationCollection>,
    task: Option<Task<()>>,
}

impl Syntax {
    pub(super) fn recolor(&self, cx: &mut App) {
        let Some(decorations) = &self.decorations else {
            return;
        };
        let style = cx.theme().highlight_theme.style.syntax.style("link_text");
        let marks = style.map(|style| {
            self.captions
                .iter()
                .map(|range| TextDecoration::new(range.clone(), style))
                .collect()
        });
        decorations.set(marks.unwrap_or_default(), cx);
    }

    pub(super) fn pending(&self) -> bool {
        self.task.is_some()
    }
}

impl Source {
    pub(super) fn refresh_syntax(&mut self, cx: &mut Context<Self>) {
        let superseded = self.syntax.task.take().is_some();
        let text = self.editor.read(cx).text();
        match plan(self.location.name(), text) {
            Scan::Skip => self.apply_captions(vec![], cx),
            Scan::Now => self.apply_captions(links::ranges(&text.to_string()), cx),
            Scan::Background => {
                let revision = self.applied;
                let text = text.clone();
                self.syntax.captions.clear();
                self.syntax.task = Some(cx.spawn(async move |weak, cx| {
                    if superseded {
                        cx.background_executor()
                            .timer(Duration::from_millis(100))
                            .await;
                    }
                    let spans = cx
                        .background_spawn(async move { links::ranges(&text.to_string()) })
                        .await;
                    let _ = weak.update(cx, |this, cx| {
                        this.syntax.task = None;
                        if this.applied == revision && language(this.location.name()) == "markdown"
                        {
                            this.apply_captions(spans, cx);
                        }
                        cx.notify();
                    });
                }));
            }
        }
    }

    fn apply_captions(&mut self, spans: Vec<Range<usize>>, cx: &mut Context<Self>) {
        if !spans.is_empty() && self.syntax.decorations.is_none() {
            self.syntax.decorations = Some(self.editor.update(cx, |state, cx| {
                state.create_decorations_collection(vec![], cx)
            }));
        }
        self.syntax.captions = spans;
        self.syntax.recolor(cx);
    }
}

#[derive(Debug, PartialEq)]
enum Scan {
    Skip,
    Now,
    Background,
}

fn plan(name: &str, text: &Rope) -> Scan {
    if text.len() > PARSE_LIMIT
        || language(name) != "markdown"
        || !text.chunks().any(|chunk| chunk.contains('['))
    {
        Scan::Skip
    } else if text.len() > INLINE_LIMIT {
        Scan::Background
    } else {
        Scan::Now
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_markdown_sources_with_possible_labels_need_work_on_the_ui_thread() {
        let link = Rope::from("[see](file.txt)");
        assert_eq!(plan("draft.MD", &link), Scan::Now);
        assert_eq!(plan("draft.markdown", &link), Scan::Now);
        assert_eq!(plan("draft.mdx", &link), Scan::Now);
        assert_eq!(plan("draft.txt", &link), Scan::Skip);
        assert_eq!(
            plan("draft.md", &Rope::from("plain".repeat(4_000))),
            Scan::Skip
        );
        let late = Rope::from(format!("{} [appendix](#last)", "前".repeat(4_000)));
        assert_eq!(plan("draft.md", &late), Scan::Background);
    }

    #[test]
    fn the_markdown_pass_has_separate_byte_budgets_for_small_and_large_files() {
        let source = |size| Rope::from(format!("[{}", "x".repeat(size - 1)));
        assert_eq!(plan("file.md", &source(INLINE_LIMIT)), Scan::Now);
        assert_eq!(plan("file.md", &source(INLINE_LIMIT + 1)), Scan::Background);
        assert_eq!(plan("file.md", &source(PARSE_LIMIT)), Scan::Background);
        assert_eq!(plan("file.md", &source(PARSE_LIMIT + 1)), Scan::Skip);
    }
}
