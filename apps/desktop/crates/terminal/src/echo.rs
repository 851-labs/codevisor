use std::{collections::VecDeque, time::Duration};

use alacritty_terminal::vte::{Parser, Perform};
use tokio::time::Instant;

const UNDERLINE: Duration = Duration::from_millis(80);
const GIVE_UP: Duration = Duration::from_millis(250);

pub(super) struct Overlay {
    pub text: String,
    pub underlined: bool,
}

#[derive(Default)]
pub(super) struct Echo {
    enabled: bool,
    paused: bool,
    guesses: Guesses,
    parser: Parser,
}

#[derive(Default)]
struct Guesses(VecDeque<(char, Instant)>);

impl Perform for Guesses {
    fn print(&mut self, c: char) {
        if self
            .0
            .pop_front()
            .is_some_and(|(expected, _)| c != expected)
        {
            self.0.clear();
        }
    }

    fn terminated(&self) -> bool {
        self.0.is_empty()
    }
}

impl Echo {
    pub fn typed(&mut self, text: &str, rtt: Option<f64>, now: Instant) {
        if let Some(ms) = rtt {
            if ms > 30. {
                self.enabled = true;
            }
            if ms < 20. {
                self.enabled = false;
            }
        }
        if !self.enabled || text.contains('\x1b') || text.len() > 256 {
            self.clear();
            return;
        }
        for c in text.chars() {
            match c {
                '\x7f' | '\x08' => {
                    self.guesses.0.pop_back();
                }
                '\r' | '\n' => {
                    self.clear();
                    self.paused = false;
                }
                c if c.is_control() => self.clear(),
                c if !self.paused => self.guesses.0.push_back((c, now)),
                _ => {}
            }
        }
    }

    pub fn received(&mut self, bytes: &[u8]) {
        if self.guesses.0.is_empty() {
            return;
        }
        let _ = self
            .parser
            .advance_until_terminated(&mut self.guesses, bytes);
        if self.guesses.0.is_empty() {
            self.parser = Parser::new();
        }
    }

    pub fn clear(&mut self) {
        self.guesses.0.clear();
        self.parser = Parser::new();
    }

    pub fn deadline(&self, now: Instant) -> Option<Instant> {
        let (_, start) = *self.guesses.0.front()?;
        Some(if now < start + UNDERLINE {
            start + UNDERLINE
        } else {
            start + GIVE_UP
        })
    }

    pub fn tick(&mut self, now: Instant) {
        if self
            .guesses
            .0
            .front()
            .is_some_and(|(_, start)| now >= *start + GIVE_UP)
        {
            self.clear();
            self.paused = true;
        }
    }

    pub fn overlay(&self, now: Instant) -> Option<Overlay> {
        let (_, start) = *self.guesses.0.front()?;
        Some(Overlay {
            text: self.guesses.0.iter().map(|(c, _)| *c).collect(),
            underlined: now >= start + UNDERLINE,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slow_link_overlay_reconciles_ansi_echo_and_stops_on_mismatch() {
        let mut echo = Echo::default();
        let start = Instant::now();
        echo.typed("a", Some(25.), start);
        assert!(echo.overlay(start).is_none());
        echo.typed("ls", Some(31.), start);
        assert!(!echo.overlay(start).unwrap().underlined);
        echo.received(b"\x1b[?25");
        echo.received(b"ll");
        let shown = echo.overlay(start + UNDERLINE).unwrap();
        assert_eq!(shown.text, "s");
        assert!(shown.underlined);
        echo.received(b"*");
        assert!(echo.overlay(start).is_none());
        echo.typed("q", Some(25.), start);
        assert!(echo.overlay(start).is_some());
        echo.typed("x", Some(19.), start);
        assert!(echo.overlay(start).is_none());
    }

    #[test]
    fn missing_echo_suspends_until_next_line() {
        let mut echo = Echo::default();
        let start = Instant::now();
        echo.typed("abc\x7f", Some(100.), start);
        assert_eq!(echo.overlay(start).unwrap().text, "ab");
        echo.tick(start + GIVE_UP);
        echo.typed("secret", None, start + GIVE_UP);
        assert!(echo.overlay(start + GIVE_UP).is_none());
        echo.typed("\rok", None, start + GIVE_UP);
        assert_eq!(echo.overlay(start + GIVE_UP).unwrap().text, "ok");
        echo.typed("\x1b[A", None, start + GIVE_UP);
        assert!(echo.overlay(start + GIVE_UP).is_none());
    }
}
