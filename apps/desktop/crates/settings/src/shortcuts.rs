use super::*;

pub(super) struct ShortcutsPage;

impl Screen for ShortcutsPage {
    fn body(&self, ui: &Ui) -> Div {
        let mut body = ui.stack().child(ui.search());
        for &(category, items) in GROUPS {
            let rows: Vec<_> = items
                .iter()
                .filter_map(|&(title, keys, context)| {
                    let keys = display(keys);
                    if ![category, title, &keys, context]
                        .iter()
                        .any(|text| ui.matches(text))
                    {
                        return None;
                    }
                    Some(
                        ui.line(title, context).child(
                            div()
                                .rounded(px(5.))
                                .border_1()
                                .border_color(ui.cx.theme().border)
                                .bg(ui.cx.theme().muted)
                                .px(px(6.))
                                .py(px(2.))
                                .text_size(px(12.))
                                .child(keys),
                        ),
                    )
                })
                .collect();
            if !rows.is_empty() {
                body = body.child(ui.section(category, rows));
            }
        }
        body
    }
}

fn display(keys: &str) -> String {
    if cfg!(target_os = "macos") {
        keys.into()
    } else {
        keys.replace('⌘', "Ctrl+")
            .replace('⌥', "Alt+")
            .replace('⇧', "Shift+")
            .replace('↩', "Enter")
            .replace('⎋', "Esc")
    }
}

type Shortcut = (&'static str, &'static str, &'static str);
const GROUPS: &[(&str, &[Shortcut])] = &[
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
                "⌘K",
                "Runs commands and jumps to workspaces",
            ),
        ],
    ),
    (
        "Browser",
        &[
            ("Zoom In", "⌘+ / ⌘=", "While browsing"),
            ("Zoom Out", "⌘-", "While browsing"),
            ("Reset Zoom", "⌘0", "While browsing"),
        ],
    ),
    (
        "Transcript",
        &[(
            "Add Selection to Chat",
            "⌘L",
            "While the Add to Chat button shows for selected text",
        )],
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
