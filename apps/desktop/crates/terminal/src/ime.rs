use std::ops::Range;

use alacritty_terminal::term::TermMode;
use gpui::{
    Bounds, ClipboardEntry, ClipboardItem, Context, EntityInputHandler, ExternalPaths, Pixels,
    Point, PromptLevel, UTF16Selection, Window,
};
use unicode_width::UnicodeWidthStr;

use crate::{
    TerminalPane,
    engine::{ClipboardRequest, Command},
};

#[derive(Default, Clone)]
pub(super) struct Composition {
    pub text: String,
    pub selection: Range<usize>,
}

impl Composition {
    pub fn len(&self) -> usize {
        self.text.encode_utf16().count()
    }

    fn boundary(&self, offset: usize) -> (usize, usize) {
        let mut units = 0;
        for (index, c) in self.text.char_indices() {
            if units >= offset {
                return (index, units);
            }
            units += c.len_utf16();
        }
        (self.text.len(), units)
    }

    pub fn columns(&self, offset: usize) -> usize {
        self.text[..self.boundary(offset).0].width()
    }

    fn replace(&mut self, range: Option<Range<usize>>, text: &str, selected: Option<Range<usize>>) {
        let range = range.unwrap_or(0..self.len());
        let (start, units) = self.boundary(range.start);
        let (end, _) = self.boundary(range.end);
        self.text.replace_range(start..end.max(start), text);
        let len = text.encode_utf16().count();
        let selection = selected.unwrap_or(len..len);
        self.selection = units + selection.start.min(len)..units + selection.end.min(len);
    }
}

impl EntityInputHandler for TerminalPane {
    fn text_for_range(
        &mut self,
        range: Range<usize>,
        actual: &mut Option<Range<usize>>,
        _: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<String> {
        let (start, from) = self.ime.boundary(range.start);
        let (end, to) = self.ime.boundary(range.end);
        *actual = Some(from..to.max(from));
        Some(self.ime.text[start..end.max(start)].to_owned())
    }

    fn selected_text_range(
        &mut self,
        _: bool,
        _: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<UTF16Selection> {
        Some(UTF16Selection {
            range: self.ime.selection.clone(),
            reversed: false,
        })
    }

    fn marked_text_range(&self, _: &mut Window, _: &mut Context<Self>) -> Option<Range<usize>> {
        (!self.ime.text.is_empty()).then(|| 0..self.ime.len())
    }

    fn unmark_text(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.ime = Composition::default();
        window.notify_text_input_changed(&self.handle);
        cx.notify();
    }

    fn replace_text_in_range(
        &mut self,
        range: Option<Range<usize>>,
        text: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.ime.replace(range, text, None);
        let committed = std::mem::take(&mut self.ime).text;
        if !committed.is_empty() {
            self.input(committed);
        }
        window.notify_text_input_changed(&self.handle);
        cx.notify();
    }

    fn replace_and_mark_text_in_range(
        &mut self,
        range: Option<Range<usize>>,
        text: &str,
        selection: Option<Range<usize>>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.ime.replace(range, text, selection);
        window.notify_text_input_changed(&self.handle);
        cx.notify();
    }

    fn bounds_for_range(
        &mut self,
        range: Range<usize>,
        _: Bounds<Pixels>,
        _: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<Bounds<Pixels>> {
        let p = self.geometry.cursor(self.screen.as_ref()?);
        let offset = self.ime.columns(range.start);
        let width = self.ime.columns(range.end).saturating_sub(offset).max(1);
        Some(self.geometry.rect(p.x + offset, p.y, width))
    }

    fn character_index_for_point(
        &mut self,
        position: Point<Pixels>,
        _: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<usize> {
        let cursor = self.geometry.cursor(self.screen.as_ref()?);
        let rect = self
            .geometry
            .rect(cursor.x, cursor.y, self.ime.text.width().max(1));
        if !rect.contains(&position) {
            return None;
        }
        let col = ((position.x - rect.left()) / self.geometry.width).floor() as usize;
        let mut units = 0;
        for c in self.ime.text.chars() {
            if self.ime.columns(units + c.len_utf16()) > col {
                break;
            }
            units += c.len_utf16();
        }
        Some(units)
    }

    fn paste(&mut self, item: ClipboardItem, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(paths) = item.entries().iter().find_map(|item| match item {
            ClipboardEntry::ExternalPaths(paths) => Some(paths),
            _ => None,
        }) {
            self.paste_paths(paths, window, cx);
        } else if let Some(text) = item.text() {
            self.paste_text(text, window, cx);
        }
    }
}

impl TerminalPane {
    pub(super) fn request_clipboard(
        &mut self,
        request: ClipboardRequest,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.visible
            || self.exited
            || self.clipboard_prompt.is_some()
            || !self.handle.is_focused(window)
            || !window.is_window_active()
        {
            return;
        }
        let Some(commands) = self.worker.as_ref().map(|w| w.commands.clone()) else {
            return;
        };
        let approval = window.prompt(PromptLevel::Warning, "Authorize Clipboard Access",
            Some("An application in this terminal is attempting to read your clipboard. Its contents will be sent to the server."),
            &["Cancel", "Allow"], cx);
        self.clipboard_prompt = Some(cx.spawn(async move |this, cx| {
            if approval.await == Ok(1)
                && let Ok(Some(read)) = this.update_in(cx, |pane, window, cx| {
                    (pane.visible && !pane.exited && pane.handle.is_focused(window))
                        .then(|| cx.read_from_clipboard_async())
                })
                && let Ok(Some(item)) = read.await
                && let Some(text) = item.text()
            {
                let _ = commands.try_send(Command::ClipboardReply(request, text));
            }
            let _ = this.update(cx, |pane, _| pane.clipboard_prompt = None);
        }));
    }

    pub(super) fn paste_paths(
        &mut self,
        paths: &ExternalPaths,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.exited || !self.visible {
            return;
        }
        self.focus(window, cx);
        let data = paths
            .paths()
            .iter()
            .map(|path| quote_path(&path.to_string_lossy()))
            .collect::<Vec<_>>()
            .join(" ");
        self.paste_text(data, window, cx);
        cx.stop_propagation();
    }

    pub(super) fn paste_clipboard(&self, window: &Window, cx: &mut Context<Self>) {
        let Some(commands) = self.worker.as_ref().map(|worker| worker.commands.clone()) else {
            return;
        };
        let read = cx.read_from_clipboard_async();
        cx.spawn_in(window, async move |this, cx| {
            if let Ok(Some(item)) = read.await {
                let _ = this.update_in(cx, |pane, window, cx| {
                    if pane.visible
                        && pane
                            .worker
                            .as_ref()
                            .is_some_and(|w| commands.same_channel(&w.commands))
                    {
                        pane.paste(item, window, cx);
                    }
                });
            }
        })
        .detach();
    }

    fn paste_text(&self, text: String, window: &mut Window, cx: &mut Context<Self>) {
        if self.exited || text.is_empty() {
            return;
        }
        let Some(worker) = &self.worker else {
            return;
        };
        let bracketed = self.mode().contains(TermMode::BRACKETED_PASTE);
        let confirm = !bracketed && text.contains(['\r', '\n']);
        let paste = Command::Paste { text, bracketed };
        if !confirm {
            self.command(paste);
            return;
        }
        let response = window.prompt(
            PromptLevel::Warning,
            "Paste multiple lines into Terminal?",
            Some("This text contains line breaks and may run commands."),
            &["Paste", "Cancel"],
            cx,
        );
        let commands = worker.commands.clone();
        cx.spawn(async move |_, _| {
            if response.await == Ok(0) {
                let _ = commands.try_send(paste);
            }
        })
        .detach();
    }
}

fn quote_path(path: &str) -> String {
    let escape = if cfg!(target_os = "windows") {
        "''"
    } else {
        "'\\''"
    };
    format!("'{}'", path.replace("'", escape))
}

pub(super) fn paste_data(text: &str, bracketed: bool) -> String {
    let clean = text.replace(['\x1b', '\u{9b}', '\0'], "");
    if bracketed {
        format!("\x1b[200~{clean}\x1b[201~")
    } else {
        clean.replace("\r\n", "\r").replace('\n', "\r")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn composition_replaces_utf16_ranges_and_maps_the_caret_to_cell_width() {
        let mut ime = Composition::default();
        ime.replace(None, "a😀か", Some(3..4));
        assert_eq!(ime.len(), 4);
        assert_eq!(ime.columns(3), 3);
        assert_eq!(ime.boundary(2), (5, 3));
        ime.replace(Some(3..4), "漢字", Some(1..2));
        assert_eq!(ime.text, "a😀漢字");
        assert_eq!(ime.selection, 4..5);
        assert_eq!(ime.columns(4), 5);
        ime.replace(None, "完成", None);
        assert_eq!(ime.text, "完成");
        assert_eq!(ime.selection, 2..2);
    }

    #[test]
    fn paste_normalizes_shell_returns_and_cannot_break_out_of_bracketed_mode() {
        assert_eq!(paste_data("a\r\nb\nc", false), "a\rb\rc");
        assert_eq!(
            paste_data("a\x1b[201~\n\0b", true),
            "\x1b[200~a[201~\nb\x1b[201~"
        );
    }
}
