use super::*;
use std::time::Instant;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Open {
    Preview,
    Keep,
}

impl Open {
    pub(super) fn click(count: usize) -> Self {
        if count > 1 { Self::Keep } else { Self::Preview }
    }
}

#[derive(Debug, Eq, PartialEq)]
enum Command<'a> {
    Activate(Open),
    Navigate(&'a str, bool),
    Step(&'a str),
    Rename,
    Delete,
    SelectAll,
    Copy,
    Search,
    Type(&'a str),
}

impl<'a> Command<'a> {
    fn accepts_repeat(&self) -> bool {
        !matches!(self, Self::Delete | Self::Type(_))
    }

    fn key(stroke: &'a Keystroke, shortcut: bool) -> Option<Self> {
        let key = stroke.key.as_str();
        let mods = stroke.modifiers;
        if shortcut {
            return match key {
                "o" | "down" => Some(Self::Activate(Open::Keep)),
                "up" => Some(Self::Step(key)),
                "backspace" | "delete" => Some(Self::Delete),
                "a" if !mods.shift => Some(Self::SelectAll),
                "c" if !mods.shift => Some(Self::Copy),
                "f" if !mods.shift && !mods.alt => Some(Self::Search),
                _ => None,
            };
        }
        if mods.alt || mods.control || mods.platform {
            return None;
        }
        match key {
            "right" | "left" => Some(Self::Step(key)),
            "up" | "down" | "home" | "end" => Some(Self::Navigate(key, mods.shift)),
            "space" => Some(Self::Activate(Open::Preview)),
            "enter" | "f2" => Some(Self::Rename),
            "delete" if !cfg!(target_os = "macos") && !mods.shift => Some(Self::Delete),
            _ => {
                let text = stroke
                    .key_char
                    .as_deref()
                    .or_else(|| (key.chars().count() == 1).then_some(key))?;
                (!text.is_empty() && !text.contains(char::is_control)).then_some(Self::Type(text))
            }
        }
    }
}

#[derive(Default)]
pub(super) struct TypeSelect {
    last: Option<Instant>,
    prefix: String,
}

impl TypeSelect {
    fn append(&mut self, text: &str) -> &str {
        let now = Instant::now();
        let elapsed = self.last.replace(now).map(|then| now.duration_since(then));
        self.extend(text, elapsed.unwrap_or_default())
    }

    fn extend(&mut self, text: &str, elapsed: Duration) -> &str {
        if elapsed >= Duration::from_secs(1) {
            self.prefix.clear();
        }
        self.prefix.push_str(&text.to_lowercase());
        &self.prefix
    }
}

impl Tree {
    fn reveal(&mut self, index: usize, extend: bool, cx: &mut Context<Self>) {
        self.model.select(index, extend, false);
        self.scroll.scroll_to_item(index, ScrollStrategy::Nearest);
        cx.notify();
    }

    fn navigate(&mut self, key: &str, extend: bool, cx: &mut Context<Self>) {
        let Some(last) = self.model.rows.len().checked_sub(1) else {
            return;
        };
        let next = match (key, self.model.position()) {
            ("home", _) | ("down", None) => 0,
            ("end", _) | ("up", None) => last,
            ("up", Some(0)) => return,
            ("up", Some(ix)) => ix - 1,
            (_, Some(ix)) if ix < last => ix + 1,
            _ => return,
        };
        self.reveal(next, extend, cx);
    }

    fn step(&mut self, key: &str, window: &mut Window, cx: &mut Context<Self>) {
        let Some(index) = self.model.position() else {
            return;
        };
        let row = &self.model.rows[index];
        let expanded = self.model.open.contains(&row.entry.path);
        let enter = key == "right";
        if self.model.searching {
            if enter && row.entry.is_directory {
                self.activate(index, Open::Keep, window, cx);
            }
            return;
        }
        if row.entry.is_directory && ((enter && !expanded) || (key == "left" && expanded)) {
            self.toggle(row.entry.path.clone(), cx);
        } else if enter {
            if self
                .model
                .rows
                .get(index + 1)
                .is_some_and(|r| r.depth > row.depth)
            {
                self.reveal(index + 1, false, cx);
            }
        } else if let Some(parent) = self.model.rows[..index]
            .iter()
            .rposition(|r| r.depth < row.depth)
        {
            self.reveal(parent, false, cx);
        }
    }

    pub(super) fn cancel(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.message = None;
        self.transfers.error = None;
        self.saved = None;
        if self.form.take().is_none() {
            self.show_search = false;
            if self.model.searching {
                self.search.update(cx, |s, cx| s.set_value("", window, cx));
                self.search(cx);
            }
        }
        self.focus.focus(window, cx);
        cx.notify();
        cx.stop_propagation();
    }

    pub(super) fn enter_results(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let search = self.search.read(cx);
        if search.focus_handle(cx).is_focused(window)
            && !search.is_composing()
            && !self.model.rows.is_empty()
        {
            self.focus.focus(window, cx);
            self.reveal(0, false, cx);
            cx.stop_propagation();
        }
    }

    pub(super) fn key(
        &mut self,
        event: &KeyDownEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let stroke = &event.keystroke;
        if stroke.key == "escape" {
            self.cancel(window, cx);
        } else if self.field.read(cx).focus_handle(cx).is_focused(window) {
            return;
        } else if self.search.read(cx).focus_handle(cx).is_focused(window) {
            if stroke.key == "down" && !stroke.modifiers.modified() {
                self.enter_results(window, cx);
            }
            return;
        } else if let Some(command) = Command::key(stroke, stroke.modifiers.secondary(cx)) {
            if !event.is_held || command.accepts_repeat() {
                self.perform_key(command, window, cx);
            }
        } else {
            return;
        }
        cx.stop_propagation();
        cx.notify();
    }

    fn perform_key(&mut self, command: Command, window: &mut Window, cx: &mut Context<Self>) {
        match command {
            Command::Activate(open) => {
                if let Some(index) = self.model.position() {
                    self.activate(index, open, window, cx);
                }
            }
            Command::SelectAll => self.model.select_all(),
            Command::Search => self.focus_search(window, cx),
            Command::Copy => self.copy_selection(cx),
            Command::Step(key) => self.step(key, window, cx),
            Command::Navigate(key, extend) => self.navigate(key, extend, cx),
            Command::Rename => {
                if let Some(path) = self.model.single() {
                    self.begin(Edit::Rename(path.to_owned()), window, cx);
                }
            }
            Command::Delete => self.delete(window, cx),
            Command::Type(text) => {
                if let Some(index) = self.model.find(self.typed.append(text)) {
                    self.reveal(index, false, cx);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{Command, Duration, Keystroke, Open, TypeSelect};

    #[test]
    fn space_and_single_click_preview_while_explicit_opens_keep_the_file() {
        let space = Keystroke::parse("space").unwrap();
        assert_eq!(
            Command::key(&space, false),
            Some(Command::Activate(Open::Preview))
        );
        assert_eq!(Open::click(1), Open::Preview);
        assert_eq!(Open::click(2), Open::Keep);
        for key in ["cmd-o", "cmd-down", "ctrl-o", "ctrl-down"] {
            let stroke = Keystroke::parse(key).unwrap();
            assert_eq!(
                Command::key(&stroke, true),
                Some(Command::Activate(Open::Keep))
            );
        }
    }

    #[test]
    fn shortcuts_leave_modified_copy_and_select_all_to_the_host() {
        for key in ["cmd-shift-c", "cmd-shift-a", "cmd-shift-f", "cmd-v"] {
            assert_eq!(Command::key(&Keystroke::parse(key).unwrap(), true), None);
        }
        assert_eq!(
            Command::key(&Keystroke::parse("cmd-backspace").unwrap(), true),
            Some(Command::Delete)
        );
        if cfg!(target_os = "macos") {
            assert_eq!(
                Command::key(&Keystroke::parse("delete").unwrap(), false),
                None
            );
        }
    }

    #[test]
    fn holding_a_key_repeats_navigation_but_not_deletion_or_type_selection() {
        assert!(Command::Navigate("down", true).accepts_repeat());
        assert!(Command::Step("right").accepts_repeat());
        assert!(!Command::Type("f").accepts_repeat());
        assert!(!Command::Delete.accepts_repeat());
    }

    #[test]
    fn type_to_select_uses_typed_characters_and_expires_after_a_second() {
        let key = Keystroke {
            key: "q".into(),
            key_char: Some("Я".into()),
            ..Default::default()
        };
        let Some(Command::Type(text)) = Command::key(&key, false) else {
            panic!("expected typing")
        };
        let mut typed = TypeSelect::default();
        assert_eq!(typed.extend(text, Duration::ZERO), "я");
        assert_eq!(typed.extend("Б", Duration::from_millis(999)), "яб");
        assert_eq!(typed.extend("A", Duration::from_secs(1)), "a");
    }
}
