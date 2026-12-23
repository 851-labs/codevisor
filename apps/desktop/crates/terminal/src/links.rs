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
    pub fn link_at(&self, at: usize) -> Option<Link> {
        let cell = self.cells.get(at)?;
        if cell.flags.contains(Flags::HIDDEN) {
            return None;
        }
        if let Some(link) = cell.hyperlink() {
            let target = link.uri();
            if !web_url(target) {
                return None;
            }
            let cells = self.span(at, |c| c.hyperlink().as_ref() == Some(&link));
            return Some(Link {
                cells,
                target: target.to_owned(),
            });
        }
        if !url_cell(cell) {
            return None;
        }
        let token = self.span(at, url_cell);
        // Never open a truncated destination at the bottom of a scrolled viewport.
        if token.end == self.cells.len()
            && self.cells[token.end - 1].flags.contains(Flags::WRAPLINE)
        {
            return None;
        }
        let start = (token.start..=at).find(|&i| {
            (i == token.start || matches!(self.cells[i - 1].c, '(' | '[' | '=' | ':'))
                && starts_web_url(&self.cells[i..token.end])
        })?;
        let mut target = String::new();
        let mut depth = 0;
        let mut end = start;
        for (index, cell) in self.cells[start..token.end].iter().enumerate() {
            if cell
                .flags
                .intersects(Flags::WIDE_CHAR_SPACER | Flags::LEADING_WIDE_CHAR_SPACER)
            {
                end += 1;
                continue;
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
            if !matches!(cell.c, '.' | ',' | ':') {
                end = start + index + 1;
            }
        }
        target.truncate(target.trim_end_matches(['.', ',', ':']).len());
        (at < end && web_url(&target)).then_some(Link {
            cells: start..end,
            target,
        })
    }

    // The VT grid stores soft wraps on the final cell, including a wide glyph's spacer.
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
        // Keep backslashes in the token so validation rejects the entire URL.
        || "-._~:/?#@!$&*+,;=%()[]\\".contains(cell.c)
}

fn starts_web_url(cells: &[Cell]) -> bool {
    ["http://", "https://"].iter().any(|scheme| {
        cells.len() >= scheme.len()
            && scheme
                .chars()
                .zip(cells)
                .all(|(c, cell)| c.eq_ignore_ascii_case(&cell.c))
    })
}

// Preserve the client's web-only policy for both OSC 8 and plain terminal output.
fn web_url(target: &str) -> bool {
    let Some((scheme, rest)) = target.split_once("://") else {
        return false;
    };
    (scheme.eq_ignore_ascii_case("https") || scheme.eq_ignore_ascii_case("http"))
        && !rest.starts_with('/')
        && !rest
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || c == '\\')
        && Url::parse(target).is_ok_and(|url| url.has_host())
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
}
