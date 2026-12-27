use super::{Rope, RopeExt, Source};
use gpui::{Context, Focusable, Window};
use gpui_component::input::{Enter, IndentInline, OutdentInline};
use std::ops::Range;

#[cfg(test)]
mod tests;

#[derive(Clone, Copy, PartialEq)]
enum Key {
    Return,
    Tab,
    Backtab,
}

struct Change {
    range: Range<usize>,
    text: String,
    select: bool,
}

impl Change {
    fn selection_after(&self) -> Range<usize> {
        let end = self.range.start + self.text.len();
        if self.select {
            self.range.start..end
        } else {
            end..end
        }
    }

    fn new(source: &Rope, selection: Range<usize>, key: Key) -> Self {
        let row = source.offset_to_point(selection.start).row;
        let start = source.line_start_offset(row);
        if key == Key::Return {
            let mut text = String::from("\n");
            text.extend(
                source
                    .slice(start..selection.start)
                    .chars()
                    .take_while(|c| matches!(c, ' ' | '\t')),
            );
            return Self {
                range: selection,
                text,
                select: false,
            };
        }
        if key == Key::Tab && selection.is_empty() {
            return Self {
                range: selection,
                text: "  ".into(),
                select: false,
            };
        }
        let end = source.offset_to_point(selection.end);
        let after = if end.column == 0 && end.row > row {
            end.row
        } else {
            end.row + 1
        };
        let range = start..source.line_start_offset(after);
        let mut text = String::with_capacity(range.len());
        let original = source.slice(range.clone()).to_string();
        for line in original.split_inclusive('\n') {
            if key == Key::Tab {
                text.push_str("  ");
                text.push_str(line);
            } else {
                text.push_str(
                    line.strip_prefix('\t')
                        .or_else(|| line.strip_prefix("  "))
                        .or_else(|| line.strip_prefix(' '))
                        .unwrap_or(line),
                );
            }
        }
        Self {
            range,
            text,
            select: true,
        }
    }
}

impl Source {
    pub(super) fn newline(&mut self, key: &Enter, window: &mut Window, cx: &mut Context<Self>) {
        if !key.secondary {
            self.indent(Key::Return, window, cx);
        }
    }

    pub(super) fn tab(&mut self, _: &IndentInline, window: &mut Window, cx: &mut Context<Self>) {
        self.indent(Key::Tab, window, cx);
    }

    pub(super) fn backtab(
        &mut self,
        _: &OutdentInline,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.indent(Key::Backtab, window, cx);
    }

    fn indent(&self, key: Key, window: &mut Window, cx: &mut Context<Self>) {
        let editor = self.editor.read(cx);
        if !self.editor.focus_handle(cx).is_focused(window)
            || self.preview
            || self.line_dialog.is_some()
            || window.has_active_prompt()
            || editor.completion_menu_state().open
            || editor.code_action_menu_state().open
            || editor.selections().len() != 1
            || !self.editor_ready(cx)
        {
            return;
        }
        let change = Change::new(editor.text(), editor.selected_range(), key);
        self.editor.update(cx, |editor, cx| {
            let selection = change.selection_after();
            if editor.text().slice(change.range.clone()) != change.text.as_str() {
                if change.range != editor.selected_range() {
                    editor.set_selected_range(change.range, cx);
                }
                editor.replace(change.text, window, cx);
            }
            if selection != editor.selected_range() {
                editor.set_selected_range(selection, cx);
            }
        });
        cx.stop_propagation();
    }
}
