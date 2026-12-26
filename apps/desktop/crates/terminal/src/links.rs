mod local;

use std::ops::Range;

use alacritty_terminal::term::cell::{Cell, Flags};
use url::Url;

use crate::screen::Snapshot;

#[derive(Debug, PartialEq, Eq)]
pub(super) struct Link {
    pub cells: Range<usize>,
    pub target: String,
}

impl Snapshot {
    pub(super) fn local_link_at(&self, at: usize) -> Option<Link> {
        self.find_link(at, true)
    }

    pub fn link_at(&self, at: usize) -> Option<Link> {
        self.find_link(at, false)
    }

    fn find_link(&self, at: usize, local: bool) -> Option<Link> {
        let cell = self.cells.get(at)?;
        if cell.flags.contains(Flags::HIDDEN) {
            return None;
        }
        if let Some(link) = cell.hyperlink() {
            let target = link.uri();
            if !self.settings.osc8_links
                || !(supported_url(target) || local && local::Target::parse(target).is_some())
            {
                return None;
            }
            let cells = self.span(at, |c| {
                !c.flags.contains(Flags::HIDDEN) && c.hyperlink().as_ref() == Some(&link)
            });
            return Some(Link {
                cells,
                target: target.to_owned(),
            });
        }
        if !self.settings.detect_urls || !url_cell(cell) {
            return None;
        }
        let token = self.span(at, url_cell);
        if token.end == self.cells.len()
            && self.cells[token.end - 1].flags.contains(Flags::WRAPLINE)
        {
            return None;
        }
        let mut search = token.start;
        while search <= at {
            let start = (search..=at).find(|&i| {
                (i == token.start
                    || matches!(self.cells[i - 1].c, '(' | '[' | '=' | ':' | ',' | ';'))
                    && starts_supported_url(self.cells.range(i..token.end))
            })?;
            let link = self.parse_link(start, token.end);
            if link.cells.contains(&at) {
                return supported_url(&link.target).then_some(link);
            }
            search = link.cells.end.max(start + 1);
        }
        None
    }

    fn parse_link(&self, start: usize, limit: usize) -> Link {
        let mut target = String::new();
        let mut depth = 0;
        let mut end = start;
        for (index, cell) in self.cells.range(start..limit).enumerate() {
            if cell
                .flags
                .intersects(Flags::WIDE_CHAR_SPACER | Flags::LEADING_WIDE_CHAR_SPACER)
            {
                end += 1;
                continue;
            }
            if matches!(cell.c, ',' | ';')
                && starts_supported_url(self.cells.range(start + index + 1..limit))
            {
                break;
            }
            match cell.c {
                '(' | '[' => depth += 1,
                ')' | ']' if depth == 0 => break,
                ')' | ']' => depth -= 1,
                _ => {}
            }
            target.push(cell.c);
            if let Some(combining) = cell.zerowidth() {
                target.extend(combining);
            }
            if !matches!(cell.c, '.' | ',' | ':' | ';') {
                end = start + index + 1;
            }
        }
        target.truncate(target.trim_end_matches(['.', ',', ':', ';']).len());
        Link {
            cells: start..end,
            target,
        }
    }

    fn span(&self, at: usize, accepts: impl Fn(&Cell) -> bool) -> Range<usize> {
        let continues = |i: usize| {
            !i.is_multiple_of(self.size.cols) || self.cells[i - 1].flags.contains(Flags::WRAPLINE)
        };
        let mut start = at;
        while start > 0 && continues(start) && accepts(&self.cells[start - 1]) {
            start -= 1;
        }
        let mut end = at + 1;
        while end < self.cells.len() && continues(end) && accepts(&self.cells[end]) {
            end += 1;
        }
        start..end
    }
}

fn url_cell(cell: &Cell) -> bool {
    if cell.flags.contains(Flags::HIDDEN) || cell.hyperlink().is_some() {
        return false;
    }
    cell.flags
        .intersects(Flags::WIDE_CHAR_SPACER | Flags::LEADING_WIDE_CHAR_SPACER)
        || cell.c.is_alphanumeric()
        || "-._~:/?#@!$&*+,;=%()[]\\".contains(cell.c)
}

fn starts_supported_url<'a>(cells: impl ExactSizeIterator<Item = &'a Cell> + Clone) -> bool {
    ["http://", "https://", "ftp://", "ftps://", "mailto:"]
        .iter()
        .any(|scheme| {
            cells.len() >= scheme.len()
                && scheme
                    .chars()
                    .zip(cells.clone())
                    .all(|(c, cell)| c.eq_ignore_ascii_case(&cell.c))
        })
}

fn unsafe_url_character(c: char) -> bool {
    c.is_control()
        || c.is_whitespace()
        || matches!(c, '\\' | '"' | '<' | '>' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
}

fn supported_url(target: &str) -> bool {
    if target.chars().any(unsafe_url_character) {
        return false;
    }
    let Ok(url) = Url::parse(target) else {
        return false;
    };
    match url.scheme() {
        "http" | "https" | "ftp" | "ftps" => {
            url.has_host()
                && target.split_once("://").is_some_and(|(scheme, rest)| {
                    scheme.eq_ignore_ascii_case(url.scheme()) && !rest.starts_with('/')
                })
        }
        "mailto" => {
            let Some((local, domain)) = url.path().split_once('@') else {
                return false;
            };
            !url.has_host()
                && !local.is_empty()
                && !local.starts_with('-')
                && !domain.is_empty()
                && !url.path().contains(['/', ',', ';'])
                && !domain.contains('@')
                && !target.as_bytes().windows(3).any(|bytes| {
                    bytes.eq_ignore_ascii_case(b"%0a")
                        || bytes.eq_ignore_ascii_case(b"%0d")
                        || bytes == b"%00"
                })
        }
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{screen::Screen, tests::viewport};

    fn output(text: &str) -> Snapshot {
        let mut screen = Screen::new(viewport());
        screen.write(text.as_bytes(), true, false);
        screen.snapshot()
    }

    #[test]
    fn detects_bare_links_across_soft_wraps_without_surrounding_punctuation() {
        let screen = output("go (https://x.io/a_(b)).");
        let link = screen.link_at(14).unwrap();
        assert_eq!(link.target, "https://x.io/a_(b)");
        assert_eq!(link.cells, 4..22);
        assert_eq!(screen.link_at(4), Some(link));
        assert_eq!(screen.link_at(3), None);
        assert_eq!(screen.link_at(22), None);
        assert_eq!(output("https://x\r\n.io").link_at(10), None);
        assert_eq!(output("https://x.\r\nio").link_at(10), None);
    }

    #[test]
    fn link_geometry_uses_grid_columns_including_wide_and_combining_text() {
        let screen = output("https://x.io/文e\u{301} ");
        let link = screen.link_at(14).unwrap();
        assert_eq!(link.target, "https://x.io/文e\u{301}");
        assert_eq!(link.cells, 0..16);
        assert_eq!(screen.link_at(16), None);
    }

    #[test]
    fn detects_the_scheme_after_a_label_and_rejects_partial_destinations() {
        let screen = output("here:https://a.test/path");
        assert_eq!(screen.link_at(0), None);
        assert_eq!(screen.link_at(8).unwrap().target, "https://a.test/path");
        assert_eq!(output(r"https://a.test\b").link_at(2), None);

        let mut screen = Screen::new(viewport());
        screen.write(b"https://a.test/path/that/continues", false, false);
        screen.local(crate::screen::Local::Scroll(
            alacritty_terminal::grid::Scroll::Top,
        ));
        assert_eq!(screen.snapshot().link_at(2), None);
    }

    #[test]
    fn both_halves_of_a_wide_osc8_label_resolve_to_the_same_destination() {
        let screen = output("12345678\x1b]8;;https://a.test\x07文語\x1b]8;;\x07");
        let link = screen.link_at(8).unwrap();
        assert_eq!(link.cells, 8..12);
        for i in 9..12 {
            assert_eq!(screen.link_at(i).unwrap(), link);
        }
    }

    #[test]
    fn local_document_links_require_an_explicit_label_and_a_local_terminal() {
        let target = if cfg!(windows) {
            "file:///C:/docs/launch%20notes.txt"
        } else {
            "file:///tmp/launch%20notes.txt"
        };
        let screen = output(&format!("\x1b]8;;{target}\x07notes\x1b]8;;\x07"));
        assert!(screen.link_at(0).is_none());
        let link = screen.local_link_at(2).expect("explicit document link");
        assert_eq!(link.cells, 0..5);
        assert_eq!(link.target, target);
        assert!(output(target).local_link_at(6).is_none());
    }

    #[test]
    fn osc8_uses_the_explicit_target_and_highlights_the_whole_label() {
        let screen = output("\x1b]8;;https://y.test\x1b\\https://x.io\x1b]8;;\x1b\\");
        let link = screen.link_at(9).unwrap();
        assert_eq!(link.target, "https://y.test");
        assert_eq!(link.cells, 0..12);
        assert_eq!(screen.link_at(12), None);
    }

    #[test]
    fn rejects_hidden_destinations_and_never_reinterprets_a_blocked_osc8_label() {
        for destination in [
            "file:///tmp/foo",
            "javascript:foo",
            "https://",
            "https:///path",
            "http://x y",
            "http://x:bad",
        ] {
            let screen = output(&format!(
                "\x1b]8;;{destination}\x07https://x.io\x1b]8;;\x07"
            ));
            assert_eq!(screen.link_at(1), None, "{destination}");
        }
        assert_eq!(output("\x1b[8mhttp://a.io").link_at(1), None);
    }

    #[test]
    fn adjacent_plain_links_and_explicit_labels_support_mail_and_file_transfer_urls() {
        let screen = output("ftp://a.io,mailto:a@b.io;");
        assert_eq!(screen.link_at(1).unwrap().target, "ftp://a.io");
        assert_eq!(screen.link_at(10), None);
        let mail = screen.link_at(23).unwrap();
        assert_eq!(mail.cells, 11..24);
        assert_eq!(mail.target, "mailto:a@b.io");
        assert_eq!(screen.link_at(24), None);
        let screen = output("\x1b]8;;ftps://example.test/pub\x07files\x1b]8;;\x07");
        assert_eq!(screen.link_at(4).unwrap().target, "ftps://example.test/pub");
    }

    #[test]
    fn disabled_detection_preserves_explicit_links_and_blocks_unsafe_or_malformed_schemes() {
        let mut screen = Screen::new(viewport());
        screen.configure(crate::settings::Settings::parse("link-url = false").into());
        screen.write(
            b"http://a.io \x1b]8;;mailto:a@b.io\x07mail\x1b]8;;\x07",
            false,
            true,
        );
        let snapshot = screen.snapshot();
        assert_eq!(snapshot.link_at(1), None);
        assert_eq!(snapshot.link_at(12).unwrap().target, "mailto:a@b.io");
        screen.configure(crate::settings::Settings::parse("link-osc8 = false").into());
        let snapshot = screen.snapshot();
        assert_eq!(snapshot.link_at(1).unwrap().target, "http://a.io");
        assert_eq!(snapshot.link_at(12), None);
        for target in [
            "data:text/plain,hi",
            "mailto:",
            "mailto://a@b.io",
            "mailto:a@b.io?x=%0D%0a",
            "ftp:///tmp",
            "https://a.io/\u{202e}x",
        ] {
            let screen = output(&format!("\x1b]8;;{target}\x07https://a.io\x1b]8;;\x07"));
            assert_eq!(screen.link_at(0), None, "{target}");
        }
    }
}
