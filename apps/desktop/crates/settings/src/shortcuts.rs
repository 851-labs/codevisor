mod definitions;

use super::*;
use definitions::{DEFINITIONS, Definition, PALETTE_KEYS};
use desktop_ui::source::TABULAR_DIGITS;
use gpui::{Hsla, Pixels, Role, SharedString, Stateful};
use std::sync::LazyLock;

pub(super) struct ShortcutsPage;

const EXTRA_TOP_INSET: Pixels = px(14.);
const KEYCAP_RADIUS: Pixels = px(5.);
const NO_MATCHES: &str = "No matching shortcuts";

static GROUPS: LazyLock<Vec<Section>> = LazyLock::new(|| catalog(Platform::current()));

impl Screen for ShortcutsPage {
    fn body(&self, ui: &Ui) -> Div {
        let body = grouped::form().pt(EXTRA_TOP_INSET);
        let query = search_text(&ui.query);
        let mut sections = GROUPS
            .iter()
            .filter_map(|group| group.view(&query, ui))
            .peekable();
        if sections.peek().is_none() {
            return body.child(
                ui.empty(NO_MATCHES)
                    .id("shortcuts-empty")
                    .role(Role::Status)
                    .aria_label(NO_MATCHES),
            );
        }
        body.children(sections)
    }
}

struct Section {
    category: &'static str,
    items: Vec<Shortcut>,
}

impl Section {
    fn view(&self, query: &str, ui: &Ui) -> Option<Div> {
        let rows: Vec<_> = self.matching(query).map(|item| item.row(ui)).collect();
        (!rows.is_empty()).then(|| grouped::SHORTCUTS.section(self.category, rows, ui.cx.theme()))
    }

    fn matching(&self, query: &str) -> impl Iterator<Item = &Shortcut> {
        self.items
            .iter()
            .filter(move |item| item.search.contains(query))
    }
}

struct Shortcut {
    title: &'static str,
    context: &'static str,
    keys: SharedString,
    description: SharedString,
    search: String,
}

impl Shortcut {
    fn new(category: &str, (title, keys, context): Definition, platform: Platform) -> Self {
        let keys = platform.display(keys);
        let names = key_names(&keys);
        let search = search_text(&format!("{category}\n{title}\n{context}\n{keys}\n{names}"));
        let description = if context.is_empty() {
            names
        } else {
            format!("{names}. {context}")
        };
        Self {
            title,
            context,
            keys: keys.into(),
            description: description.into(),
            search,
        }
    }

    fn row(&self, ui: &Ui) -> Stateful<Div> {
        ui.line(self.title, self.context)
            .id(self.title)
            .role(Role::Label)
            .aria_label(self.title)
            .aria_value(self.description.clone())
            .child(keycap(self.keys.clone(), ui.cx.theme().foreground))
    }
}

fn keycap(keys: SharedString, ink: Hsla) -> Div {
    div()
        .relative()
        .flex_none()
        .whitespace_nowrap()
        .rounded(KEYCAP_RADIUS)
        .bg(ink.opacity(0.06))
        .px(px(6.))
        .py(px(2.))
        .text_size(px(12.))
        .line_height(px(15.))
        .font_features(TABULAR_DIGITS.clone())
        .child(keys)
        .child(
            div()
                .absolute()
                .inset_0()
                .rounded(KEYCAP_RADIUS)
                .border(px(0.5))
                .border_color(ink.opacity(0.12)),
        )
}

fn catalog(platform: Platform) -> Vec<Section> {
    DEFINITIONS
        .iter()
        .map(|&(category, rows)| Section {
            category,
            items: rows
                .iter()
                .map(|&item| Shortcut::new(category, item, platform))
                .collect(),
        })
        .collect()
}

#[derive(Clone, Copy)]
enum Platform {
    Mac,
    Windows,
    Linux,
}

impl Platform {
    fn current() -> Self {
        if cfg!(target_os = "macos") {
            Self::Mac
        } else if cfg!(target_os = "linux") {
            Self::Linux
        } else {
            Self::Windows
        }
    }

    fn display(self, keys: &str) -> String {
        let keys = match (self, keys) {
            (Self::Mac, _) => return keys.into(),
            (_, PALETTE_KEYS) => "⌘K / ⇧⌘P",
            (_, "⌘W") => "⌘W / ⇧⌘W",
            (_, "⌘R") => "⌘R / F5",
            (_, "⇧⌘R") => "⇧⌘R / ⇧F5 / ⌘F5",
            (Self::Linux, "⌥⌘↑") => "⌥⌘↑ / Ctrl+Alt+PgUp",
            (Self::Linux, "⌥⌘↓") => "⌥⌘↓ / Ctrl+Alt+PgDn",
            (Self::Linux, "⌥⌘←") => "⌥⌘← / Ctrl+Shift+PgUp",
            (Self::Linux, "⌥⌘→") => "⌥⌘→ / Ctrl+Shift+PgDn",
            _ => keys,
        };

        keys.replace("⇧⌘", "Ctrl+Shift+")
            .replace("⌥⌘", "Ctrl+Alt+")
            .replace('⌘', "Ctrl+")
            .replace('⌥', "Alt+")
            .replace('⇧', "Shift+")
            .replace('↩', "Enter")
            .replace('⎋', "Esc")
    }
}

fn key_names(keys: &str) -> String {
    keys.replace("↑ ↓", "↑ / ↓")
        .replace("← →", "← / →")
        .replace("Ctrl+", "Control-")
        .replace("Alt+", "Alt-")
        .replace("Shift+", "Shift-")
        .replace("Esc", "Escape")
        .replace("PgUp", "Page Up")
        .replace("PgDn", "Page Down")
        .replace('⌘', "Command-")
        .replace('⌥', "Option-")
        .replace('⇧', "Shift-")
        .replace('↩', "Return")
        .replace('⎋', "Escape")
        .replace('↑', "Up Arrow")
        .replace('↓', "Down Arrow")
        .replace('←', "Left Arrow")
        .replace('→', "Right Arrow")
        .replace(" / ", " or ")
}

fn search_text(text: &str) -> String {
    let mut normalized = text
        .trim()
        .to_lowercase()
        .replace("cmd", "command")
        .replace("pgup", "page up")
        .replace("pgdn", "page down")
        .replace("pageup", "page up")
        .replace("pagedown", "page down")
        .replace("ctrl", "control");
    for modifier in ["command", "control", "option", "alt", "shift"] {
        if normalized.contains(modifier) {
            let prefix = format!("{modifier} ");
            normalized = normalized
                .replace(&format!("{modifier}+"), &prefix)
                .replace(&format!("{modifier}-"), &prefix);
        }
    }
    normalized
        .replace("shift command ", "command shift ")
        .replace("option command ", "command option ")
}

#[cfg(test)]
mod tests;
