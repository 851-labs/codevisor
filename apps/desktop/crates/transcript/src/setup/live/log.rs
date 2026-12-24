use gpui::SharedString;
use std::collections::VecDeque;

const LINE_LIMIT: usize = 8192;
const LINES: usize = 256;
const BYTE_LIMIT: usize = 256 * 1024;

#[derive(Default)]
pub(super) struct Log {
    lines: VecDeque<SharedString>,
    bytes: usize,
    pub(super) omitted: usize,
}

impl Log {
    pub(super) fn push(&mut self, line: String) {
        self.bytes += line.len();
        self.lines.push_back(line.into());
        while self.lines.len() > LINES || self.bytes > BYTE_LIMIT {
            let Some(first) = self.lines.pop_front() else {
                break;
            };
            self.omitted += 1;
            self.bytes -= first.len();
        }
    }

    pub(super) fn failure(&mut self, message: &str) -> String {
        let mut tail = message.lines().rev().filter_map(plain);
        let Some(reason) = tail.next() else {
            return "Worktree setup failed. Check the project and try again.".into();
        };
        if self.lines.is_empty() {
            let earlier = tail.take(LINES).collect::<Vec<_>>();
            for line in earlier.into_iter().rev() {
                self.push(line);
            }
        }
        if !self.lines.iter().any(|line| line.as_ref() == reason) {
            self.push(reason.clone());
        }
        const LIMIT: usize = 240;
        if reason.len() <= LIMIT {
            reason
        } else {
            let end = reason.floor_char_boundary(LIMIT);
            format!("{}…", &reason[..end])
        }
    }

    pub(super) fn len(&self) -> usize {
        self.lines.len()
    }

    pub(super) fn lines(&self) -> impl Iterator<Item = SharedString> + '_ {
        self.lines.iter().cloned()
    }

    pub(super) fn text(&self) -> String {
        self.lines
            .iter()
            .map(SharedString::as_ref)
            .collect::<Vec<_>>()
            .join("\n")
    }
}

pub(super) fn plain(raw: &str) -> Option<String> {
    let mut chars = raw.chars().peekable();
    let mut out = String::new();
    while let Some(ch) = chars.next() {
        match ch {
            '\u{1b}' if chars.next_if_eq(&']').is_some() => {
                while let Some(next) = chars.next() {
                    if next == '\u{7}' || next == '\u{1b}' && chars.next_if_eq(&'\\').is_some() {
                        break;
                    }
                }
            }
            '\u{1b}' if chars.next_if_eq(&'[').is_some() => {
                chars.find(|c| ('@'..='~').contains(c));
            }
            '\t' => out.push_str("    "),
            '\r' | '\n' | '\u{2028}' | '\u{2029}' => out.push(' '),
            '\u{061c}'
            | '\u{200e}'
            | '\u{200f}'
            | '\u{202a}'..='\u{202e}'
            | '\u{2066}'..='\u{2069}' => {}
            _ if ch.is_control() => {}
            _ => out.push(ch),
        }
        if out.len() > LINE_LIMIT {
            out.truncate(out.floor_char_boundary(LINE_LIMIT - '…'.len_utf8()));
            out.push('…');
            break;
        }
    }
    (!out.trim().is_empty()).then_some(out)
}
