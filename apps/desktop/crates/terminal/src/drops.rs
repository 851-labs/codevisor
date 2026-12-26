use crate::{TerminalPane, clipboard::Shell};
use gpui::{Context, EntityInputHandler, Window};

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
pub(super) use macos::Target;

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "linux")]
pub(super) use linux::Target;

const MAX_BYTES: usize = 1024 * 1024;

impl TerminalPane {
    pub(super) fn paste_workspace_link(
        &mut self,
        link: &desktop_core::WorkspaceLink,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        cx.stop_propagation();
        if let Some(address) = self.session.workspace_link(link)
            && let Some(payload) = Payload::decode(address.as_bytes(), true)
        {
            self.paste_drop(payload, window, cx);
        }
    }

    pub(super) fn can_drop(&self, window: &Window) -> bool {
        self.writable() && self.clipboard_prompt.is_none() && !window.has_active_prompt()
    }

    fn paste_drop(&mut self, payload: Payload, window: &mut Window, cx: &mut Context<Self>) {
        if !self.can_drop(window) {
            return;
        }
        self.focus(window, cx);
        if !self.ime.text.is_empty() {
            self.unmark_text(window, cx);
        }
        self.paste_text(payload.into_paste(self.shell), window, cx);
    }
}

enum Payload {
    Url(String),
    Text(String),
    #[cfg(target_os = "macos")]
    Files(Vec<String>),
}

impl Payload {
    fn decode(bytes: &[u8], url: bool) -> Option<Self> {
        if bytes.is_empty() || bytes.len() > MAX_BYTES {
            return None;
        }
        let value = std::str::from_utf8(bytes).ok()?;
        if value
            .chars()
            .any(|c| c.is_control() && (url || !matches!(c, '\t' | '\r' | '\n')))
        {
            return None;
        }
        if !url {
            return Some(Self::Text(value.to_owned()));
        }
        desktop_core::web_address::dropped_url(value).map(Self::Url)
    }

    fn into_paste(self, shell: Shell) -> String {
        match self {
            Self::Url(url) => shell.escape(&url),
            Self::Text(text) => text,
            #[cfg(target_os = "macos")]
            Self::Files(paths) => shell.paths(paths).unwrap_or_default(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::clipboard::{needs_confirmation, paste_data};

    #[test]
    fn link_flavor_escapes_only_for_the_server_shell_and_keeps_its_spelling() {
        let url = "https://Example.net/query%20tag?x=1&note=it's#top";
        let render = |shell| {
            Payload::decode(url.as_bytes(), true)
                .unwrap()
                .into_paste(shell)
        };
        assert_eq!(
            render(Shell::Unix),
            r"https://Example.net/query%20tag\?x=1\&note=it\'s\#top"
        );
        assert_eq!(
            render(Shell::PowerShell),
            "'https://Example.net/query%20tag?x=1&note=it''s#top'"
        );
    }

    #[test]
    fn native_links_and_toolbar_links_agree_on_local_addresses_and_secrets() {
        let native = Payload::decode(
            b"http://ipv4-127-0-0-1.proxy.localhost:52667/guide/log%20view?tag=dev&group=one#top",
            true,
        )
        .unwrap();
        let toolbar = Payload::decode(
            b"http://127.0.0.1:52667/guide/log%20view?tag=dev&group=one#top",
            true,
        )
        .unwrap();
        assert_eq!(
            native.into_paste(Shell::Unix),
            toolbar.into_paste(Shell::Unix)
        );
        for address in [
            "https://user:password@example.org",
            "https://example.org/#access_token=private",
            "https://proxy.localhost:4111/v1/plugins/panes/start",
            "https://unknown.proxy.localhost/",
        ] {
            assert!(Payload::decode(address.as_bytes(), true).is_none());
        }
    }

    #[test]
    fn a_plain_text_flavor_is_not_reinterpreted_as_a_link_or_a_path() {
        for value in [
            "https://example.net/a?b&c",
            "notes & $words",
            "/tmp/a b",
            " λ\t行 ",
        ] {
            let item = Payload::decode(value.as_bytes(), false).unwrap();
            assert_eq!(item.into_paste(Shell::PowerShell), value);
        }
    }

    #[test]
    fn dropped_lines_keep_confirmation_and_do_not_gain_a_trailing_return() {
        let text = Payload::decode(b"one\r\ntwo", false)
            .unwrap()
            .into_paste(Shell::Unix);
        assert!(needs_confirmation(&text, false));
        assert!(!needs_confirmation(&text, true));
        assert_eq!(paste_data(&text, false), "one\rtwo");
        assert_eq!(paste_data(&text, true), "\x1b[200~one\r\ntwo\x1b[201~");
    }

    #[test]
    fn malformed_link_flavors_and_terminal_control_sequences_are_rejected() {
        for link in [
            "not a URL",
            "file:///tmp/link",
            "http://a/\nnext",
            "http://",
            "\tssh://host",
        ] {
            assert!(Payload::decode(link.as_bytes(), true).is_none());
        }
        for value in ["", "\x1b[201~", "\u{9b}201~", "hi\0", "\u{3}"] {
            assert!(Payload::decode(value.as_bytes(), false).is_none());
        }
        assert!(Payload::decode(&[0xff], false).is_none());
        assert!(Payload::decode(&vec![b'x'; MAX_BYTES + 1], false).is_none());
    }
}
