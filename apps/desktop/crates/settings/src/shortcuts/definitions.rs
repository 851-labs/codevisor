pub(super) type Definition = (&'static str, &'static str, &'static str);
pub(super) const PALETTE_KEYS: &str = "⌘K / ⇧⌘K";
pub(super) const DEFINITIONS: &[(&str, &[Definition])] = &[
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
                "Closes the focused pane in the selected tab",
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
                "While the Add to Chat button shows for selected text",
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
            ("Move Between Options", "↑ ↓", ""),
            ("Move Between Pages", "← →", ""),
            ("Select Option by Number", "1–9", ""),
            ("Toggle Highlighted Option", "Space", ""),
            ("Submit Answer", "↩", ""),
            ("Dismiss Without Answering", "⎋", ""),
        ],
    ),
];
