use std::path::Path;

use alacritty_terminal::term::{ClipboardType, TermMode};
use async_channel::Sender;
use gpui::{
    App, ClipboardEntry, ClipboardItem, ClipboardReadError, Context, ExternalPaths, PromptLevel,
    Task, Window,
};

use crate::{
    TerminalPane,
    engine::{ClipboardRequest, Command},
    screen::Local,
    settings::ClipboardWrite,
};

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

#[derive(Clone, Copy)]
pub(super) enum Shell {
    Unix,
    PowerShell,
}

impl Shell {
    pub(super) fn from_directory(cwd: &str) -> Self {
        let drive = matches!(
            cwd.as_bytes(),
            [b'a'..=b'z' | b'A'..=b'Z', b':', b'/' | b'\\', ..]
        );
        if drive || cwd.starts_with(r"\\") {
            Self::PowerShell
        } else if cwd.starts_with('/') || !cfg!(target_os = "windows") {
            Self::Unix
        } else {
            Self::PowerShell
        }
    }

    pub(super) fn for_platform(self, platform: &str) -> Self {
        match platform {
            "win32" | "windows" => Self::PowerShell,
            "darwin" | "macos" | "linux" => Self::Unix,
            _ => self,
        }
    }

    fn clipboard_text(self, item: ClipboardItem) -> Option<String> {
        let groups = item.entries().iter().filter_map(|entry| match entry {
            ClipboardEntry::ExternalPaths(paths) => Some(paths.paths().iter()),
            _ => None,
        });
        self.paths(groups.flatten()).or_else(|| item.text())
    }

    pub(super) fn escape(self, value: &str) -> String {
        match self {
            Self::Unix => escape_unix_path(value),
            Self::PowerShell => quote_powershell_path(value),
        }
    }

    pub(super) fn paths(self, paths: impl IntoIterator<Item = impl AsRef<Path>>) -> Option<String> {
        let files: Vec<_> = paths
            .into_iter()
            .map(|path| self.escape(&path.as_ref().to_string_lossy()))
            .collect();
        (!files.is_empty()).then(|| files.join(" "))
    }
}

impl TerminalPane {
    fn accepts_clipboard(&self, commands: &Sender<Command>, window: &Window) -> bool {
        self.writable()
            && self.focused(window)
            && self
                .worker
                .as_ref()
                .is_some_and(|w| commands.same_channel(&w.commands))
    }

    pub(super) fn defer_clipboard(
        &self,
        cx: &mut Context<Self>,
        action: impl FnOnce(&mut Self, &mut Window, &mut Context<Self>) + 'static,
    ) {
        let Some(commands) = self.worker.as_ref().map(|worker| worker.commands.clone()) else {
            return;
        };
        let weak = cx.weak_entity();
        cx.defer(move |cx| {
            let _ = weak.update_in(cx, |pane, window, cx| {
                if pane.accepts_clipboard(&commands, window) {
                    action(pane, window, cx);
                }
            });
        });
    }

    pub(super) fn select(&self, action: Local) {
        self.command(Command::Local(action));
        self.copy_on_select();
    }

    pub(super) fn copy_on_select(&self) {
        for &target in self.settings.copy_on_select {
            self.command(Command::CopyOnSelect(target));
        }
    }

    pub(super) fn write_from_terminal(
        &mut self,
        target: ClipboardType,
        text: String,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        match self.settings.clipboard_write {
            ClipboardWrite::Deny => return,
            ClipboardWrite::Allow => return write(target, text, cx),
            ClipboardWrite::Ask if self.clipboard_prompt.is_some() => return,
            ClipboardWrite::Ask => {}
        }
        let response = window.prompt(
            PromptLevel::Warning,
            "Authorize Clipboard Access",
            Some("An application in this terminal is attempting to write to your clipboard."),
            &["Cancel", "Allow"],
            cx,
        );
        self.clipboard_prompt = Some(cx.spawn_in(window, async move |this, cx| {
            let confirmed = response.await == Ok(1);
            let _ = this.update_in(cx, |pane, window, cx| {
                pane.clipboard_prompt = None;
                if confirmed && pane.writable() && pane.focused(window) {
                    write(target, text, cx);
                }
            });
        }));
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
        if let Some(text) = self.shell.clipboard_text(item) {
            self.paste_text(text, window, cx);
        }
    }

    pub(super) fn request_clipboard(
        &mut self,
        request: ClipboardRequest,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.settings.clipboard_read || self.clipboard_prompt.is_some() {
            return;
        }
        let Some(commands) = self.worker.as_ref().map(|worker| worker.commands.clone()) else {
            return;
        };
        let approval = window.prompt(PromptLevel::Warning, "Authorize Clipboard Access",
            Some("An application in this terminal is attempting to read your clipboard. Its contents will be sent to the server."),
            &["Cancel", "Allow"], cx);
        self.clipboard_prompt = Some(cx.spawn(async move |this, cx| {
            if approval.await == Ok(1)
                && let Ok(Some(read)) = this.update_in(cx, |pane, window, cx| {
                    pane.accepts_clipboard(&commands, window)
                        .then(|| read(request.target, cx))
                })
                && let Ok(Some(item)) = read.await
            {
                let _ = this.update_in(cx, |pane, window, _| {
                    if pane.accepts_clipboard(&commands, window)
                        && pane.settings.clipboard_read
                        && let Some(text) = pane.shell.clipboard_text(item)
                    {
                        let _ = commands.try_send(Command::ClipboardReply(request, text));
                    }
                });
            }
            let _ = this.update(cx, |pane, _| pane.clipboard_prompt = None);
        }));
    }

    pub(super) fn paste_workspace_path(
        &mut self,
        file: &desktop_core::WorkspaceFile,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        cx.stop_propagation();
        if self.writable()
            && let Some(path) = self.session.workspace_path(file)
            && let Some(text) = self.shell.paths([path])
        {
            self.focus(window, cx);
            self.paste_text(text, window, cx);
        }
    }

    pub(super) fn paste_paths(
        &mut self,
        paths: &ExternalPaths,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.can_drop(window) {
            return;
        }
        #[cfg(target_os = "linux")]
        if paths.paths().is_empty() {
            self.paste_external_text(paths, window, cx);
            return;
        }
        self.focus(window, cx);
        if let Some(text) = self.shell.paths(paths.paths().iter()) {
            self.paste_text(text, window, cx);
        }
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
                    if pane.accepts_clipboard(&commands, window) {
                        pane.paste_item(item, window, cx);
                    }
                });
            }
        })
        .detach();
    }

    pub(super) fn paste_text(&mut self, text: String, window: &mut Window, cx: &mut Context<Self>) {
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

fn escape_unix_path(path: &str) -> String {
    if path.contains(['\r', '\n']) {
        return format!("'{}'", path.replace('\'', "'\\''"));
    }
    let mut escaped = String::with_capacity(path.len());
    for c in path.chars() {
        if "\\ ()[]{}<>\"'`!#$&;|*?\t".contains(c) {
            escaped.push('\\');
        }
        escaped.push(c);
    }
    escaped
}

fn quote_powershell_path(path: &str) -> String {
    let mut quoted = String::from("'");
    for c in path.chars() {
        if matches!(c, '\'' | '\u{2018}'..='\u{201b}') {
            quoted.push('\'');
        }
        quoted.push(c);
    }
    quoted.push('\'');
    quoted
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
    fn dropped_paths_use_the_server_shell_even_when_client_paths_disagree() {
        let unix = Shell::from_directory("/workspace");
        let windows = Shell::from_directory(r"C:\workspace");
        let files = ["/tmp/project", r"/tmp/a b/文's $x![1]\x"];
        assert_eq!(
            unix.paths(files).unwrap(),
            r"/tmp/project /tmp/a\ b/文\'s\ \$x\!\[1\]\\x"
        );
        assert_eq!(
            unix.for_platform("win32").paths(files).unwrap(),
            r"'/tmp/project' '/tmp/a b/文''s $x![1]\x'"
        );
        let files = [r"C:\A B\me's"];
        assert_eq!(windows.paths(files).unwrap(), r"'C:\A B\me''s'");
        for platform in ["linux", "darwin"] {
            assert_eq!(
                windows.for_platform(platform).paths(files).unwrap(),
                r"C:\\A\ B\\me\'s"
            );
        }
    }

    #[test]
    fn powershell_quotes_typographic_apostrophes_only_in_file_paths() {
        let shell = Shell::from_directory(r"\\host\share");
        let text = "it’s $x; test";
        assert_eq!(shell.paths([text]).unwrap(), "'it'’s $x; test'");
        let item = ClipboardItem::new_string(text.to_owned());
        assert_eq!(shell.clipboard_text(item).as_deref(), Some(text));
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
