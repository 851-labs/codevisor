mod context;
mod items;
use super::{
    Direction::*,
    commands::Command::{self, *},
};
pub(crate) use context::State;
use gpui::{App, KeyBinding, Menu, MenuItem as Item, OsAction, SystemMenuType, actions};
use gpui_component::input;
pub(super) use items::BROWSER;

actions!(
    desktop,
    [
        About, ShowSetup, Quit, Hide, HideOthers, ShowAll, Minimize, Zoom, FullScreen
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
        cx.set_menus(State::default().menus());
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
        ("cmd-g", "ctrl-g", FindNext),
        ("cmd-shift-g", "ctrl-shift-g", FindPrevious),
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
    let mut keys = Vec::new();
    if !mac {
        keys.extend([
            KeyBinding::new("ctrl-q", Quit, Some("Desktop && !Terminal")),
            KeyBinding::new("f11", FullScreen, Some("Desktop && !Terminal")),
            KeyBinding::new("ctrl-shift-p", Palette, Some("Desktop")),
            KeyBinding::new("ctrl-shift-w", Close, Some("Desktop")),
        ]);
    }
    keys.extend(pairs.into_iter().map(|(apple, other, action)| {
        let context = if matches!(action, FindNext | FindPrevious) {
            "ChatSearch"
        } else if matches!(action, PreviousWorkspace | NextWorkspace) {
            "Desktop || (Desktop > (Input && mode != editor))"
        } else if !mac && reserved_for_terminal(action) {
            "Desktop && !Terminal"
        } else {
            "Desktop"
        };
        KeyBinding::new(if mac { apple } else { other }, action, Some(context))
    }));
    keys
}

fn reserved_for_terminal(command: Command) -> bool {
    matches!(
        command,
        NewChat | NewTab | Close | ToggleSidebar | Find | Palette | Back | Forward | Split(Right)
    )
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
    fn terminal_control_chords_belong_to_the_shell_and_shift_shortcuts_reach_the_window() {
        use gpui::{KeyContext, Keymap, Keystroke};
        let map = Keymap::new(bindings(false));
        let layers = ["Root", "Desktop", "Terminal"].map(|name| KeyContext::parse(name).unwrap());
        let resolve = |chord, depth| {
            map.bindings_for_input(&[Keystroke::parse(chord).unwrap()], &layers[..depth])
                .0
        };
        for chord in [
            "ctrl-k", "ctrl-w", "ctrl-d", "ctrl-q", "ctrl-t", "ctrl-b", "ctrl-f", "ctrl-n",
            "ctrl-[", "ctrl-]", "f11",
        ] {
            assert!(!resolve(chord, 2).is_empty(), "{chord} needed on desktop");
            assert!(
                resolve(chord, 3).is_empty(),
                "{chord} intercepted inside terminal"
            );
        }
        for (chord, command) in [("ctrl-shift-p", Palette), ("ctrl-shift-w", Close)] {
            for depth in [2, 3] {
                assert!(resolve(chord, depth)[0].action().partial_eq(&command));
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
