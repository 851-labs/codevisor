use super::{Part, Tool, string};
use crate::{TranscriptPane, attachment, markdown, output::Output, patch::Patch};
use desktop_ui::{column, muted, row};
use gpui::{AnyElement, Context, div, prelude::*, px};
use gpui_component::diff::DiffFile;
use serde_json::Value;
use similar::{ChangeTag, TextDiff};
use std::{
    fmt,
    sync::{
        Arc, OnceLock,
        atomic::{AtomicU64, Ordering},
    },
};

const INPUT_LIMIT: usize = 512 * 1024;
const PATCH_LIMIT: usize = 128 * 1024;
const LINE_LIMIT: usize = 2048;
const LINE_BYTES: usize = 8192;

pub(crate) struct Edit {
    pub output: Output,
    language: String,
    revision: u64,
    display: OnceLock<Option<Display>>,
}

struct Display {
    files: Arc<[DiffFile]>,
    lines: usize,
}

impl fmt::Debug for Edit {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Edit")
            .field("revision", &self.revision)
            .finish_non_exhaustive()
    }
}

impl Tool {
    pub(super) fn edit(&mut self, value: &Value) {
        let old = value["oldText"].as_str().unwrap_or_default();
        let new = value["newText"].as_str().unwrap_or_default();
        let path = string(value, "path");
        let language = attachment::language(&path).to_owned();
        self.parts.push(Part::File(path));
        if old.len() + new.len() > INPUT_LIMIT {
            self.code("Before", old.to_owned(), "");
            self.code("After", new.to_owned(), "");
            return;
        }
        let diff = TextDiff::configure()
            .algorithm(similar::Algorithm::Patience)
            .diff_lines(old, new);
        for change in diff.iter_all_changes() {
            match change.tag() {
                ChangeTag::Insert => self.added += 1,
                ChangeTag::Delete => self.removed += 1,
                ChangeTag::Equal => {}
            }
        }
        let body = diff.unified_diff().context_radius(3).to_string();
        if !body.is_empty() {
            static NEXT: AtomicU64 = AtomicU64::new(0);
            self.parts.push(Part::Edit(Edit {
                output: Output::new("Changes", body, "diff"),
                language,
                revision: NEXT.fetch_add(1, Ordering::Relaxed),
                display: OnceLock::new(),
            }));
        }
    }
}

impl Display {
    fn parse(body: &str, language: &str) -> Option<Self> {
        if !body.starts_with("@@ -") || body.len() > PATCH_LIMIT {
            return None;
        }
        let mut lines = 0;
        for line in body.lines() {
            lines += 1;
            if lines > LINE_LIMIT || line.len() > LINE_BYTES {
                return None;
            }
        }
        let mut files = DiffFile::parse(&format!("--- a/change\n+++ b/change\n{body}")).ok()?;
        let file = files.pop()?;
        if !files.is_empty() || file.additions() + file.deletions() == 0 || file.is_truncated() {
            return None;
        }
        let file = file.with_language(language.to_owned());
        Some(Self {
            files: Arc::from([file]),
            lines,
        })
    }
}

impl Edit {
    fn display(&self) -> Option<&Display> {
        self.display
            .get_or_init(|| Display::parse(&self.output.text, &self.language))
            .as_ref()
    }

    pub(crate) fn render(
        &self,
        pane: &TranscriptPane,
        id: String,
        live: bool,
        cx: &mut Context<TranscriptPane>,
    ) -> AnyElement {
        let Some(display) = self.display() else {
            return pane.output(id, &self.output, live, cx);
        };
        column()
            .id(id.clone())
            .min_w_0()
            .w_full()
            .gap(px(4.))
            .text_size(px(12.))
            .child(
                row()
                    .child(muted(self.output.label.clone(), cx).text_size(px(11.)))
                    .child(div().flex_1())
                    .child(markdown::copy_named(
                        self.output.text.clone(),
                        "Copy patch",
                        cx,
                    )),
            )
            .child(Patch::edit(
                format!("{id}:{}", self.revision),
                display.files.clone(),
                display.lines,
            ))
            .into_any_element()
    }
}

#[cfg(test)]
mod tests;
