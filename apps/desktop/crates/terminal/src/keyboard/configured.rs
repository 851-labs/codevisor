mod action;
mod parse;
mod sequence;
mod series;
mod tables;

use std::{collections::HashMap, fmt, sync::Arc};

use alacritty_terminal::{grid::Scroll, term::ClipboardType};
use gpui::{Context, KeyDownEvent, Keystroke, Modifiers, Window};

use super::{Platform, prefers_text};
use crate::{TerminalPane, engine::Command, screen::Local};
use action::{Action, FontSize, ScrollBy};
pub(super) use sequence::Sequence;
use tables::Table;
pub(super) use tables::Tables;

const MAX_BINDINGS: usize = 512;
const MAX_STEPS: usize = 32;
const MAX_BINDING_BYTES: usize = 4096;

#[derive(Clone, Default)]
pub(crate) struct Bindings {
    root: KeySet,
    tables: HashMap<Arc<str>, KeySet>,
    last: Option<parse::ChainTarget>,
    cleared: bool,
}

#[derive(Clone, Default, PartialEq)]
struct KeySet {
    shortcuts: HashMap<Modifiers, HashMap<String, Binding>>,
    count: usize,
}

#[derive(Clone, PartialEq)]
struct Binding {
    action: Action,
    performable: bool,
}

impl PartialEq for Bindings {
    fn eq(&self, other: &Self) -> bool {
        self.cleared == other.cleared && self.root == other.root && self.tables == other.tables
    }
}

impl fmt::Debug for Bindings {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Bindings")
            .field("count", &self.len())
            .field("tables", &self.tables.len())
            .field("cleared", &self.cleared)
            .finish()
    }
}

impl fmt::Debug for KeySet {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("KeySet")
            .field("count", &self.count)
            .finish()
    }
}

impl Bindings {
    fn len(&self) -> usize {
        self.root.len() + self.tables.values().map(KeySet::len).sum::<usize>()
    }

    #[cfg(test)]
    fn resolve(&self, event: &KeyDownEvent, selected: bool, writable: bool) -> Option<&Action> {
        Tables::default().resolve(self, None, event, selected, writable)
    }
}

impl KeySet {
    fn len(&self) -> usize {
        self.count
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

    fn available(
        &self,
        selected: bool,
        writable: bool,
        stack: &Tables,
        bindings: &Bindings,
    ) -> bool {
        !self.performable
            || self.action.actions().iter().any(|action| match action {
                Action::Copy | Action::ShowSelection | Action::Adjust(_) => selected,
                Action::Paste | Action::PasteSelection | Action::Send(_) | Action::Clear => {
                    writable
                }
                Action::Table(op) => stack.can_run(op, bindings),
                _ => true,
            })
    }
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
        self.watch_sequence(cx);
        let forward = action.as_ref().is_some_and(Action::forwards);
        if let Some(text) = flush.as_ref().filter(|_| !forward) {
            self.input(text.as_str());
        }
        let Some(action) = action else {
            return Route::Default;
        };
        if matches!(action, Action::Unbind) {
            return Route::Raw;
        }
        if !event.is_held || action.repeatable() {
            self.apply_binding(action, window, cx);
        }
        if forward {
            if let Some(text) = flush {
                self.input(text);
            }
            return Route::Raw;
        }
        Route::Consumed
    }

    fn apply_binding(&mut self, action: Action, window: &mut Window, cx: &mut Context<Self>) {
        match action {
            Action::Ignore | Action::Unbind | Action::Sequence(_) | Action::EndSequence => {}
            Action::Table(op) => self.keyboard.tables.run(op, &self.settings.bindings),
            Action::Series(_) => {
                for step in action.into_actions() {
                    self.apply_binding(step, window, cx);
                }
            }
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
