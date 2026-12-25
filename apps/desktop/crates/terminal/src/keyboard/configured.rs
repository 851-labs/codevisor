mod action;
mod sequence;

use std::{collections::HashMap, fmt, sync::Arc};

use alacritty_terminal::{grid::Scroll, term::ClipboardType};
use gpui::{Context, KeyDownEvent, Keystroke, Modifiers, Window};

use super::{Platform, prefers_text};
use crate::{TerminalPane, engine::Command, screen::Local};
use action::{Action, FontSize, ScrollBy};
pub(super) use sequence::Sequence;

const MAX_BINDINGS: usize = 512;
const MAX_STEPS: usize = 32;
const MAX_BINDING_BYTES: usize = 4096;

#[derive(Clone, Default, PartialEq)]
pub(crate) struct Bindings {
    shortcuts: HashMap<Modifiers, HashMap<String, Binding>>,
    count: usize,
    cleared: bool,
}

#[derive(Clone, PartialEq)]
struct Binding {
    action: Action,
    performable: bool,
}

impl fmt::Debug for Bindings {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Bindings")
            .field("count", &self.len())
            .field("cleared", &self.cleared)
            .finish()
    }
}

impl Bindings {
    fn len(&self) -> usize {
        self.count
    }

    pub(crate) fn apply(&mut self, source: &str) {
        if source.is_empty() || source == "clear" {
            self.shortcuts.clear();
            self.count = 0;
            self.cleared = source == "clear";
            return;
        }
        if source.len() > MAX_BINDING_BYTES || source.chars().any(char::is_control) {
            return;
        }
        let Some((trigger, action)) = source.split_once('=') else {
            return;
        };
        let trigger = trigger.trim();
        let guarded = trigger.strip_prefix("performable:");
        let mut steps = Vec::new();
        for key in guarded.unwrap_or(trigger).split('>') {
            let Some(step) = parse_key(key) else {
                return;
            };
            if steps.len() == MAX_STEPS {
                return;
            }
            steps.push(step);
        }
        let Some(action) = Action::parse(action.trim_start()) else {
            return;
        };
        if steps
            .iter()
            .enumerate()
            .any(|(i, (_, key))| key == "catch_all" && (i == 0 || i + 1 != steps.len()))
            || (steps.len() == 1 && matches!(action, Action::EndSequence))
        {
            return;
        }
        let remove = steps.len() > 1 && matches!(action, Action::Unbind);
        self.install(
            &steps,
            Binding {
                action,
                performable: guarded.is_some(),
            },
            remove,
            self.len() == MAX_BINDINGS,
        );
    }

    fn install(
        &mut self,
        steps: &[(Modifiers, String)],
        binding: Binding,
        remove: bool,
        full: bool,
    ) {
        let Some(((modifiers, key), tail)) = steps.split_first() else {
            return;
        };
        let old = self
            .shortcuts
            .get(modifiers)
            .and_then(|entries| entries.get(key));
        if (remove || full) && old.is_none() {
            return;
        }
        let before = old.map_or(0, Binding::len);
        let items = self.shortcuts.entry(*modifiers).or_default();
        if tail.is_empty() {
            if remove {
                items.remove(key);
            } else {
                items.insert(key.clone(), binding);
            }
        } else {
            let entry = items.entry(key.clone()).or_insert_with(Binding::prefix);
            if !matches!(entry.action, Action::Sequence(_)) && !remove {
                *entry = Binding::prefix();
            }
            let Action::Sequence(children) = &mut entry.action else {
                return;
            };
            let child_full = full && children.len() != 0;
            Arc::make_mut(children).install(tail, binding, remove, child_full);
            if children.len() == 0 {
                items.remove(key);
            }
        }
        self.count = self.count - before + items.get(key).map_or(0, Binding::len);
        if items.is_empty() {
            self.shortcuts.remove(modifiers);
        }
    }

    fn resolve(&self, event: &KeyDownEvent, selected: bool, writable: bool) -> Option<&Action> {
        if (!self.cleared && self.shortcuts.is_empty()) || prefers_text(event) {
            return None;
        }
        let key = &event.keystroke;
        if let Some(binding) = self.lookup(key)
            && (!binding.performable || binding.available(selected, writable))
        {
            return Some(&binding.action);
        }
        self.cleared.then_some(&Action::Unbind)
    }

    fn lookup(&self, key: &Keystroke) -> Option<&Binding> {
        let entries = self.shortcuts.get(&key.modifiers);
        let fallback = || self.shortcuts.get(&Modifiers::none())?.get("catch_all");
        let Some(entries) = entries else {
            return fallback();
        };
        let name = match key.key.as_str() {
            "return" => "enter",
            other => other,
        };
        entries
            .get(name)
            .or_else(|| {
                let text = key.key_char.as_deref()?;
                if text == name || text.chars().count() != 1 {
                    return None;
                }
                entries.get(text)
            })
            .or_else(|| entries.get("catch_all"))
            .or_else(fallback)
    }
}

impl Binding {
    fn prefix() -> Self {
        Self {
            action: Action::Sequence(Arc::default()),
            performable: false,
        }
    }

    fn len(&self) -> usize {
        match &self.action {
            Action::Sequence(children) => children.len(),
            _ => 1,
        }
    }

    fn available(&self, selected: bool, writable: bool) -> bool {
        match self.action {
            Action::Copy | Action::ShowSelection | Action::Adjust(_) => selected,
            Action::Paste | Action::PasteSelection | Action::Send(_) | Action::Clear => writable,
            _ => true,
        }
    }
}

fn parse_key(trigger: &str) -> Option<(Modifiers, String)> {
    if trigger.len() > 96 {
        return None;
    }
    let mut modifiers = Modifiers::none();
    let lowercase = trigger.to_ascii_lowercase();
    let mut parts = lowercase.split('+');
    let key = parts.next_back()?;
    for part in parts {
        let flag = match part {
            "ctrl" | "control" => &mut modifiers.control,
            "alt" | "option" | "opt" => &mut modifiers.alt,
            "cmd" | "command" | "super" => &mut modifiers.platform,
            "shift" => &mut modifiers.shift,
            _ => return None,
        };
        if *flag {
            return None;
        }
        *flag = true;
    }
    let name = match key {
        "arrowup" | "arrow_up" => "up",
        "arrowdown" | "arrow_down" => "down",
        "arrowleft" | "arrow_left" => "left",
        "arrowright" | "arrow_right" => "right",
        "page_up" => "pageup",
        "page_down" => "pagedown",
        "return" => "enter",
        "esc" => "escape",
        "minus" => "-",
        "equal" => "=",
        "comma" => ",",
        "period" => ".",
        "slash" => "/",
        "backslash" => "\\",
        "backquote" => "\x60",
        "semicolon" => ";",
        "quote" => "'",
        "bracket_left" | "bracketleft" => "[",
        "bracket_right" | "bracketright" => "]",
        "catch_all" | "space" | "tab" | "enter" | "escape" | "backspace" | "insert" | "delete"
        | "home" | "end" | "pageup" | "pagedown" | "up" | "left" | "right" | "down" => key,
        k if k
            .strip_prefix('f')
            .and_then(|n| n.parse::<u8>().ok())
            .is_some_and(|n| (1..=35).contains(&n)) =>
        {
            k
        }
        k if k.chars().count() == 1 && !k.contains(['>', ':', ' ']) => k,
        _ => return None,
    };
    if modifiers == Modifiers::command() && matches!(name, "k" | "[" | "]") {
        return None;
    }
    Some((modifiers, name.into()))
}

pub(super) enum Route {
    Default,
    Raw,
    Consumed,
}

impl TerminalPane {
    pub(super) fn configured_key(
        &mut self,
        event: &KeyDownEvent,
        selected: bool,
        platform: Platform,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Route {
        let (flush, action) = self.keyboard.advance(
            &self.settings.bindings,
            event,
            selected,
            self.writable(),
            self.mode(),
            platform,
        );
        if let Some(text) = flush {
            self.input(text);
        }
        self.watch_sequence(cx);
        let Some(action) = action else {
            return Route::Default;
        };
        if matches!(action, Action::Unbind) {
            return Route::Raw;
        }
        if !event.is_held || action.repeatable() {
            self.apply_binding(action, window, cx);
        }
        Route::Consumed
    }

    fn apply_binding(&mut self, action: Action, window: &mut Window, cx: &mut Context<Self>) {
        match action {
            Action::Ignore | Action::Unbind | Action::Sequence(_) | Action::EndSequence => {}
            Action::Send(text) if text.contains(['\r', '\n']) => self.paste_text(text, window, cx),
            Action::Send(text) => self.input(text),
            Action::Copy => self.command(Command::Copy(ClipboardType::Clipboard)),
            Action::Paste => self.paste_clipboard(window, cx),
            Action::PasteSelection => self.paste_selection(window, cx),
            Action::SelectAll => self.select(Local::SelectAll),
            Action::Adjust(selection) => self.select(Local::Adjust(selection)),
            Action::ShowSelection => self.command(Command::Local(Local::ScrollToSelection)),
            Action::Clear => self.clear(),
            Action::Reload => crate::reload_ghostty_config(cx),
            Action::Scroll(direction) => {
                if let Some(screen) = &self.screen {
                    self.command(Command::Local(Local::Scroll(
                        direction.scroll(screen.size.rows),
                    )));
                }
            }
            Action::Jump(prompt, count) => {
                self.command(Command::Local(Local::Prompt(prompt, count)))
            }
            Action::Font(change) => self.set_size(change.resolve(self.font_size), cx),
        }
    }
}

impl ScrollBy {
    fn scroll(self, rows: usize) -> Scroll {
        match self {
            Self::Top => Scroll::Top,
            Self::Bottom => Scroll::Bottom,
            Self::PageUp => Scroll::PageUp,
            Self::PageDown => Scroll::PageDown,
            Self::Lines(lines) => Scroll::Delta(-lines),
            Self::Pages(pages) => Scroll::Delta((-pages * rows as f32).round() as i32),
        }
    }
}

impl FontSize {
    fn resolve(self, current: f32) -> f32 {
        match self {
            Self::Set(points) => points,
            Self::Change(delta) => current + delta,
            Self::Reset => crate::paint::FONT_SIZE,
        }
    }
}

#[cfg(test)]
mod tests;
