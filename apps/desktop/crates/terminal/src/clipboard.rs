use alacritty_terminal::term::{ClipboardType, TermMode};
use gpui::{
    App, ClipboardEntry, ClipboardItem, ClipboardReadError, Context, ExternalPaths, PromptLevel,
    Task, Window,
};

use crate::{
    TerminalPane,
    engine::{ClipboardRequest, Command},
    screen::Local,
};

// GPUI exposes the primary selection on Linux. Elsewhere keep Ghostty's
// selection clipboard separate from normal copy/paste within the app.
#[cfg(not(target_os = "linux"))]
struct Selection(String);
#[cfg(not(target_os = "linux"))]
impl gpui::Global for Selection {}

pub(super) fn write(target: ClipboardType, text: String, cx: &mut App) {
    match target {
        ClipboardType::Clipboard => cx.write_to_clipboard(ClipboardItem::new_string(text)),
        #[cfg(target_os = "linux")]
        ClipboardType::Selection => cx.write_to_primary(ClipboardItem::new_string(text)),
        #[cfg(not(target_os = "linux"))]
        ClipboardType::Selection => cx.set_global(Selection(text)),
    }
}

fn selection(cx: &App) -> Option<ClipboardItem> {
    #[cfg(target_os = "linux")]
    {
        cx.read_from_primary()
    }
    #[cfg(not(target_os = "linux"))]
    cx.try_global::<Selection>()
        .map(|s| ClipboardItem::new_string(s.0.clone()))
}

fn read(
    target: ClipboardType,
    cx: &App,
) -> Task<Result<Option<ClipboardItem>, ClipboardReadError>> {
    match target {
        ClipboardType::Clipboard => cx.read_from_clipboard_async(),
        ClipboardType::Selection => Task::ready(Ok(selection(cx))),
    }
}

impl TerminalPane {
    pub(super) fn select(&self, action: Local) {
        self.command(Command::Local(action));
        self.update_primary();
    }

    pub(super) fn update_primary(&self) {
        if cfg!(target_os = "linux") {
            self.command(Command::Copy(ClipboardType::Selection));
        }
    }

    pub(super) fn paste_selection(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.writable()
            && let Some(item) = selection(cx)
        {
            self.paste_item(item, window, cx);
        }
    }

    pub(super) fn paste_item(
        &mut self,
        item: ClipboardItem,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if let Some(paths) = item.entries().iter().find_map(|item| match item {
            ClipboardEntry::ExternalPaths(paths) => Some(paths),
            _ => None,
        }) {
            self.paste_paths(paths, window, cx);
        } else if let Some(text) = item.text() {
            self.paste_text(text, window, cx);
        }
    }

    pub(super) fn request_clipboard(
        &mut self,
        request: ClipboardRequest,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.writable() || self.clipboard_prompt.is_some() || !self.focused(window) {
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
                    (pane.writable() && pane.focused(window)).then(|| read(request.target, cx))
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
        if !self.writable() {
            return;
        }
        self.focus(window, cx);
        let data = paths
            .paths()
            .iter()
            .map(|path| quote_path(&path.to_string_lossy(), cfg!(target_os = "windows")))
            .collect::<Vec<_>>()
            .join(" ");
        self.paste_text(data, window, cx);
        cx.stop_propagation();
    }

    pub(super) fn paste_clipboard(&self, window: &mut Window, cx: &mut Context<Self>) {
        if !self.writable() {
            return;
        }
        let Some(commands) = self.worker.as_ref().map(|worker| worker.commands.clone()) else {
            return;
        };
        self.focus(window, cx);
        let read = cx.read_from_clipboard_async();
        cx.spawn_in(window, async move |this, cx| {
            if let Ok(Some(item)) = read.await {
                let _ = this.update_in(cx, |pane, window, cx| {
                    if pane.writable()
                        && pane.focused(window)
                        && pane
                            .worker
                            .as_ref()
                            .is_some_and(|w| commands.same_channel(&w.commands))
                    {
                        pane.paste_item(item, window, cx);
                    }
                });
            }
        })
        .detach();
    }

    fn paste_text(&mut self, text: String, window: &mut Window, cx: &mut Context<Self>) {
        if !self.writable() || text.is_empty() || self.clipboard_prompt.is_some() {
            return;
        }
        let bracketed = self.mode().contains(TermMode::BRACKETED_PASTE);
        if !needs_confirmation(&text, bracketed) {
            self.command(Command::Paste {
                text,
                confirmed: false,
            });
            return;
        }
        let response = window.prompt(
            PromptLevel::Warning,
            "Warning: Potentially Unsafe Paste",
            Some("This text contains line breaks and may run commands."),
            &["Allow", "Cancel"],
            cx,
        );
        self.clipboard_prompt = Some(cx.spawn_in(window, async move |this, cx| {
            let confirmed = response.await == Ok(0);
            let _ = this.update_in(cx, |pane, window, _| {
                pane.clipboard_prompt = None;
                if confirmed && pane.writable() && pane.focused(window) {
                    pane.command(Command::Paste { text, confirmed });
                }
            });
        }));
    }
}

pub(super) fn needs_confirmation(text: &str, bracketed: bool) -> bool {
    !bracketed && text.contains(['\r', '\n'])
}

fn quote_path(path: &str, windows: bool) -> String {
    if windows {
        return format!("'{}'", path.replace('\'', "''"));
    }
    if path.contains(['\r', '\n']) {
        return format!("'{}'", path.replace('\'', "'\\''"));
    }
    // Match Ghostty.Shell.escape for text inserted into a live shell prompt.
    let mut escaped = String::with_capacity(path.len());
    for c in path.chars() {
        if "\\ ()[]{}<>\"'`!#$&;|*?\t".contains(c) {
            escaped.push('\\');
        }
        escaped.push(c);
    }
    escaped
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
    fn dropped_paths_escape_shell_characters_without_quoting_plain_unix_paths() {
        assert_eq!(quote_path("/tmp/project", false), "/tmp/project");
        assert_eq!(
            quote_path("/tmp/a b/文's $x![1]\\x", false),
            r"/tmp/a\ b/文\'s\ \$x\!\[1\]\\x"
        );
        assert_eq!(quote_path("C:\\A B\\me's", true), "'C:\\A B\\me''s'");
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
