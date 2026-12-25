use super::*;
use gpui::{FontFeatures, Role, SharedString};
use std::sync::LazyLock;

pub(super) struct ShortcutsPage;

static GROUPS: LazyLock<Vec<Section>> = LazyLock::new(|| catalog(cfg!(target_os = "macos")));

impl Screen for ShortcutsPage {
    fn body(&self, ui: &Ui) -> Div {
        let mut body = ui.stack().child(ui.search());
        let mut found = false;
        let query = search_text(&ui.query);
        for group in GROUPS.iter() {
            let rows: Vec<_> = group.matching(&query).map(|item| item.row(ui)).collect();
            if !rows.is_empty() {
                found = true;
                body = body.child(ui.section(group.category, rows));
            }
        }
        body.when(!found, |body| body.child(ui.empty("No matching shortcuts")))
    }
}

struct Section {
    category: &'static str,
    items: Vec<Shortcut>,
}

impl Section {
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
    fn new(category: &str, (title, keys, context): Definition, mac: bool) -> Self {
        let keys = display(keys, mac);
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

    fn row(&self, ui: &Ui) -> Div {
        static DIGITS: LazyLock<FontFeatures> =
            LazyLock::new(|| FontFeatures(vec![("tnum".into(), 1)].into()));
        let ink = ui.cx.theme().foreground;
        let keycap = div()
            .flex_none()
            .rounded(px(5.))
            .border(px(0.5))
            .border_color(ink.opacity(0.12))
            .bg(ink.opacity(0.06))
            .px(px(6.))
            .py(px(2.))
            .text_size(px(12.))
            .font_features(DIGITS.clone())
            .child(self.keys.clone());
        div().child(
            ui.line(self.title, self.context)
                .w_full()
                .id(self.title)
                .role(Role::Label)
                .aria_label(self.title)
                .aria_value(self.description.clone())
                .child(keycap),
        )
    }
}

fn catalog(mac: bool) -> Vec<Section> {
    DEFINITIONS
        .iter()
        .map(|&(category, rows)| Section {
            category,
            items: rows
                .iter()
                .map(|&item| Shortcut::new(category, item, mac))
                .collect(),
        })
        .collect()
}

fn display(keys: &str, mac: bool) -> String {
    if mac {
        keys.into()
    } else if keys == PALETTE_KEYS {
        "Ctrl+K / Ctrl+Shift+P".into()
    } else {
        let keys = if cfg!(target_os = "linux") {
            match keys {
                "⌥⌘↑" => "⌥⌘↑ / Ctrl+Alt+PgUp",
                "⌥⌘↓" => "⌥⌘↓ / Ctrl+Alt+PgDn",
                "⌥⌘←" => "⌥⌘← / Ctrl+Shift+PgUp",
                "⌥⌘→" => "⌥⌘→ / Ctrl+Shift+PgDn",
                _ => keys,
            }
        } else {
            keys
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
    keys.replace("Ctrl+", "Control-")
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

type Definition = (&'static str, &'static str, &'static str);
const PALETTE_KEYS: &str = "⌘K / ⇧⌘K";
const DEFINITIONS: &[(&str, &[Definition])] = &[
    (
        "Chats",
        &[
            ("New Chat", "⌘N", ""),
            (
                "Archive Workspace",
                "⇧⌘A",
                "Archives the workspace on screen, or the selected bot in Bots",
            ),
        ],
    ),
    (
        "Tabs & Splits",
        &[
            ("New Tab", "⌘T", ""),
            (
                "Close Split",
                "⌘W",
                "Closes the selected tab when a pane has focus",
            ),
            (
                "Reopen Closed Pane",
                "⇧⌘T",
                "Brings back the most recently closed pane of this workspace",
            ),
            ("Select Tab 1–9", "⌘1–⌘9", ""),
            (
                "Previous Sidebar Item",
                "⇧⌘[",
                "Previous tab while the sidebar is hidden",
            ),
            (
                "Next Sidebar Item",
                "⇧⌘]",
                "Next tab while the sidebar is hidden",
            ),
            ("Previous Workspace", "⌥⌘↑", ""),
            ("Next Workspace", "⌥⌘↓", ""),
            ("Previous Split", "⌥⌘[", ""),
            ("Next Split", "⌥⌘]", ""),
            ("Split Right", "⌘D", ""),
            ("Split Down", "⇧⌘D", ""),
        ],
    ),
    (
        "View",
        &[
            ("Switch to Bots", "⌥⌘←", "While Bots is on"),
            ("Switch to Code", "⌥⌘→", "While Bots is on"),
            (
                "Back",
                "⌘[",
                "Returns to the previous sidebar selection, in Bots and Code",
            ),
            ("Forward", "⌘]", "Undoes Back"),
            ("Show/Hide Sidebar", "⌘B", "In Bots and Code"),
            ("Show/Hide Inspector", "⌥⌘B", "While a workspace is open"),
            (
                "Command Palette…",
                PALETTE_KEYS,
                "Runs commands and jumps to workspaces. In a terminal, use the shortcut with Shift.",
            ),
            ("Settings…", "⌘,", ""),
        ],
    ),
    (
        "Browser",
        &[
            ("Open Location", "⌘L", "While browsing"),
            ("Reload Page", "⌘R", "While browsing"),
            ("Reload Page Ignoring Cache", "⇧⌘R", "While browsing"),
            ("Zoom In", "⌘+ / ⌘=", "While browsing"),
            ("Zoom Out", "⌘-", "While browsing"),
            ("Reset Zoom", "⌘0", "While browsing"),
        ],
    ),
    (
        "Transcript",
        &[
            (
                "Find…",
                "⌘F",
                "Searches the current chat, file or browser page",
            ),
            ("Find Next", "⌘G", "In a chat or browser page"),
            ("Find Previous", "⇧⌘G", "In a chat or browser page"),
            (
                "Add Selection to Chat",
                "⌘L",
                "With text selected in the transcript",
            ),
        ],
    ),
    (
        "Composer",
        &[
            ("Send Message", "↩", "While the composer has focus"),
            ("Queue Message", "⌘↩", "While an agent is working"),
            (
                "Insert Line Break",
                "⇧↩ / ⌥↩",
                "While the composer has focus",
            ),
            (
                "Dismiss Suggestions",
                "⎋",
                "While the suggestion list is open",
            ),
        ],
    ),
    (
        "Question Picker",
        &[
            ("Move Between Options", "← ↑ → ↓", ""),
            ("Select Option by Number", "1–9", ""),
            ("Toggle Highlighted Option", "Space", ""),
            ("Submit Answer", "↩", ""),
            ("Dismiss Without Answering", "⎋", ""),
        ],
    ),
];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn linux_page_keys_are_searchable_by_name_or_keycap() {
        for (query, title) in [
            ("ctrl-alt-page up", "Previous Workspace"),
            ("ctrl+alt+pgdn", "Next Workspace"),
            ("ctrl-shift-pageup", "Switch to Bots"),
            ("Control Shift Page Down", "Switch to Code"),
        ] {
            assert!(matches(&catalog(true), query).is_empty());
            let pc = catalog(false);
            if cfg!(target_os = "linux") {
                assert_eq!(matches(&pc, query), [title], "{query}");
            } else {
                assert!(matches(&pc, query).is_empty());
            }
        }
    }

    fn matches(groups: &[Section], query: &str) -> Vec<&'static str> {
        let query = search_text(query);
        groups
            .iter()
            .flat_map(|group| group.matching(&query))
            .map(|item| item.title)
            .collect()
    }

    #[test]
    fn search_keeps_plus_and_minus_keys_distinct_from_separators() {
        let mac = catalog(true);
        let pc = catalog(false);
        for (groups, zoom_in, zoom_out) in [(&mac, "⌘+", "⌘-"), (&pc, "Ctrl++", "Ctrl+-")] {
            assert_eq!(matches(groups, zoom_in), ["Zoom In"]);
            assert_eq!(matches(groups, zoom_out), ["Zoom Out"]);
        }
    }

    #[test]
    fn search_finds_context_categories_and_written_out_chords() {
        let mac = catalog(true);
        assert_eq!(matches(&mac, "  Cmd-Shift-D "), ["Split Down"]);
        assert_eq!(matches(&mac, "OPTION RETURN"), ["Insert Line Break"]);
        assert_eq!(matches(&mac, "selected bot"), ["Archive Workspace"]);
        assert!(matches(&mac, "Tabs & Splits").contains(&"Select Tab 1–9"));
        let pc = catalog(false);
        assert_eq!(matches(&pc, "ctrl-alt-up"), ["Previous Workspace"]);
        assert!(matches(&pc, "cmd-shift-d").is_empty());
        assert_eq!(
            matches(&pc, "ctrl-l"),
            ["Open Location", "Add Selection to Chat"]
        );
        assert_eq!(matches(&mac, "Cmd-Shift-G"), ["Find Previous"]);
    }

    #[test]
    fn terminal_palette_shortcuts_are_searchable_by_platform() {
        for (mac, primary, alternate, unsupported) in [
            (true, "cmd-k", "cmd-shift-k", "cmd-shift-p"),
            (false, "ctrl-k", "ctrl-shift-p", "ctrl-shift-k"),
        ] {
            let groups = catalog(mac);
            for query in [primary, alternate, "terminal"] {
                assert!(
                    matches(&groups, query).contains(&"Command Palette…"),
                    "{query}"
                );
            }
            assert!(!matches(&groups, unsupported).contains(&"Command Palette…"));
        }
    }

    #[test]
    fn desktop_bindings_use_native_modifier_order_and_include_find_and_settings() {
        let mac = catalog(true);
        let other_platforms = catalog(false);
        for (title, apple, other) in [
            ("Split Down", "⇧⌘D", "Ctrl+Shift+D"),
            (
                "Previous Workspace",
                "⌥⌘↑",
                if cfg!(target_os = "linux") {
                    "Ctrl+Alt+↑ / Ctrl+Alt+PgUp"
                } else {
                    "Ctrl+Alt+↑"
                },
            ),
            ("Settings…", "⌘,", "Ctrl+,"),
            ("Find…", "⌘F", "Ctrl+F"),
            ("Command Palette…", "⌘K / ⇧⌘K", "Ctrl+K / Ctrl+Shift+P"),
        ] {
            for (groups, keys) in [(&mac, apple), (&other_platforms, other)] {
                let item = groups
                    .iter()
                    .flat_map(|g| &g.items)
                    .find(|item| item.title == title)
                    .unwrap();
                assert_eq!(item.keys.as_ref(), keys);
            }
        }
    }
}
