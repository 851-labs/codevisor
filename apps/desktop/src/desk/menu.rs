use super::{
    Direction::*,
    commands::Command::{self, *},
};
use gpui::{App, KeyBinding, Menu, MenuItem as Item, OsAction, SystemMenuType, actions};
use gpui_component::input;

actions!(
    desktop,
    [
        About, Quit, Hide, HideOthers, ShowAll, Minimize, Zoom, FullScreen
    ]
);

pub(crate) fn install(cx: &mut App) {
    cx.on_action(|_: &Hide, cx| cx.hide());
    cx.on_action(|_: &HideOthers, cx| cx.hide_other_apps());
    cx.on_action(|_: &ShowAll, cx| cx.unhide_other_apps());
    cx.bind_keys(bindings(cfg!(target_os = "macos")));
    if cfg!(target_os = "macos") {
        cx.bind_keys([
            KeyBinding::new("cmd-q", Quit, None),
            KeyBinding::new("cmd-h", Hide, None),
            KeyBinding::new("cmd-alt-h", HideOthers, None),
            KeyBinding::new("cmd-m", Minimize, None),
            KeyBinding::new("cmd-ctrl-f", FullScreen, None),
        ]);
        cx.set_menus(menus());
    }
}

fn bindings(mac: bool) -> Vec<KeyBinding> {
    let pairs = [
        ("cmd-n", "ctrl-n", NewChat),
        ("cmd-k", "ctrl-k", Palette),
        ("cmd-,", "ctrl-,", Settings),
        ("cmd-t", "ctrl-t", NewTab),
        ("cmd-shift-t", "ctrl-shift-t", Reopen),
        ("cmd-w", "ctrl-w", Close),
        ("cmd-b", "ctrl-b", ToggleSidebar),
        ("cmd-alt-b", "ctrl-alt-b", ToggleInspector),
        ("cmd-f", "ctrl-f", Find),
        ("cmd-shift-a", "ctrl-shift-a", Archive),
        ("cmd-d", "ctrl-d", Split(Right)),
        ("cmd-shift-d", "ctrl-shift-d", Split(Down)),
        ("cmd-[", "ctrl-[", Back),
        ("cmd-]", "ctrl-]", Forward),
        ("cmd-shift-[", "ctrl-shift-[", PreviousItem),
        ("cmd-shift-]", "ctrl-shift-]", NextItem),
        ("cmd-alt-[", "ctrl-alt-[", PreviousSplit),
        ("cmd-alt-]", "ctrl-alt-]", NextSplit),
        ("cmd-alt-up", "ctrl-alt-up", PreviousWorkspace),
        ("cmd-alt-down", "ctrl-alt-down", NextWorkspace),
        ("cmd-alt-left", "ctrl-alt-left", Bots),
        ("cmd-alt-right", "ctrl-alt-right", Code),
        ("cmd-1", "ctrl-1", SelectTab(0)),
        ("cmd-2", "ctrl-2", SelectTab(1)),
        ("cmd-3", "ctrl-3", SelectTab(2)),
        ("cmd-4", "ctrl-4", SelectTab(3)),
        ("cmd-5", "ctrl-5", SelectTab(4)),
        ("cmd-6", "ctrl-6", SelectTab(5)),
        ("cmd-7", "ctrl-7", SelectTab(6)),
        ("cmd-8", "ctrl-8", SelectTab(7)),
        ("cmd-9", "ctrl-9", SelectTab(8)),
    ];
    pairs
        .into_iter()
        .map(|(apple, other, action)| {
            let context = if matches!(action, PreviousWorkspace | NextWorkspace) {
                "Desktop || (Desktop > (Input && mode != editor))"
            } else if !mac && reserved_for_terminal(action) {
                "Desktop && !Terminal"
            } else {
                "Desktop"
            };
            KeyBinding::new(if mac { apple } else { other }, action, Some(context))
        })
        .collect()
}

fn reserved_for_terminal(command: Command) -> bool {
    matches!(
        command,
        NewChat | NewTab | Close | ToggleSidebar | Find | Palette | Back | Forward | Split(Right)
    )
}

fn menus() -> Vec<Menu> {
    vec![
        Menu::new("Codevisor Rust").items([
            Item::action("About Codevisor Rust Alpha", About),
            Item::separator(),
            Item::action("Settings…", Settings),
            Item::action("Codevisor Account…", Account),
            Item::separator(),
            Item::os_submenu("Services", SystemMenuType::Services),
            Item::separator(),
            Item::action("Hide Codevisor Rust", Hide),
            Item::action("Hide Others", HideOthers),
            Item::action("Show All", ShowAll),
            Item::separator(),
            Item::action("Quit Codevisor Rust", Quit),
        ]),
        Menu::new("File").items([
            Item::action("New Chat", NewChat),
            Item::action("New Bot…", NewBot),
            Item::action("New Project…", NewProject),
            Item::separator(),
            Item::action("New Tab", NewTab),
            Item::action("Close Split", Close),
            Item::action("Reopen Closed Pane", Reopen),
            Item::separator(),
            Item::action("Archive Workspace…", Archive),
            Item::action("Connect to Server…", Connect),
        ]),
        Menu::new("Edit").items([
            Item::os_action("Undo", input::Undo, OsAction::Undo),
            Item::os_action("Redo", input::Redo, OsAction::Redo),
            Item::separator(),
            Item::os_action("Cut", input::Cut, OsAction::Cut),
            Item::os_action("Copy", input::Copy, OsAction::Copy),
            Item::os_action("Paste", input::Paste, OsAction::Paste),
            Item::os_action("Select All", input::SelectAll, OsAction::SelectAll),
            Item::separator(),
            Item::action("Find…", Find),
        ]),
        Menu::new("View").items([
            Item::action("Command Palette…", Palette),
            Item::separator(),
            Item::action("Switch to Bots", Bots),
            Item::action("Switch to Code", Code),
            Item::action("Show/Hide Sidebar", ToggleSidebar),
            Item::action("Show/Hide Inspector", ToggleInspector),
            Item::separator(),
            Item::action("Split Left", Split(Left)),
            Item::action("Split Right", Split(Right)),
            Item::action("Split Up", Split(Up)),
            Item::action("Split Down", Split(Down)),
            Item::action("Move Split to Tab", DetachSplit),
            Item::separator(),
            Item::action("Toggle Full Screen", FullScreen),
        ]),
        Menu::new("Go").items([
            Item::action("Back", Back),
            Item::action("Forward", Forward),
            Item::separator(),
            Item::action("Previous Sidebar Item", PreviousItem),
            Item::action("Next Sidebar Item", NextItem),
            Item::action("Previous Workspace", PreviousWorkspace),
            Item::action("Next Workspace", NextWorkspace),
            Item::separator(),
            Item::action("Previous Tab in Workspace", PreviousTab),
            Item::action("Next Tab in Workspace", NextTab),
            Item::submenu(Menu::new("Select Tab").items(
                (0..9).map(|index| Item::action(format!("Tab {}", index + 1), SelectTab(index))),
            )),
            Item::separator(),
            Item::action("Previous Split", PreviousSplit),
            Item::action("Next Split", NextSplit),
            Item::action("Focus Split Left", FocusSplit(Left)),
            Item::action("Focus Split Right", FocusSplit(Right)),
            Item::action("Focus Split Above", FocusSplit(Up)),
            Item::action("Focus Split Below", FocusSplit(Down)),
        ]),
        Menu::new("Window").items([
            Item::action("Minimize", Minimize),
            Item::action("Zoom", Zoom),
        ]),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn every_desktop_shortcut_parses_and_has_a_unique_chord_on_both_platforms() {
        for mac in [true, false] {
            let shortcuts = bindings(mac);
            let mut used = HashSet::new();
            for entry in &shortcuts {
                assert!(used.insert(entry.keystrokes()[0].clone()));
            }
            for tab in 0..9 {
                assert!(
                    shortcuts
                        .iter()
                        .any(|b| b.action().partial_eq(&SelectTab(tab)))
                );
            }
        }
    }

    #[test]
    fn command_bindings_preserve_shell_controls_on_non_apple_platforms() {
        for command in [
            NewTab,
            Close,
            ToggleSidebar,
            Find,
            Palette,
            Back,
            Split(Right),
        ] {
            assert!(reserved_for_terminal(command));
        }
        for command in [SelectTab(1), Split(Down), ToggleInspector] {
            assert!(!reserved_for_terminal(command));
        }
    }
}
