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
    for (apple, other, action) in pairs {
        let context = if !action.supported_on_runner() {
            "Desktop && !Runner"
        } else if matches!(action, FindNext | FindPrevious) {
            "ChatSearch"
        } else if matches!(action, Back | Forward) {
            if mac {
                "(Desktop || (Desktop > Input)) && !BrowserPane"
            } else {
                "(Desktop || (Desktop > Input)) && !Terminal"
            }
        } else if matches!(action, PreviousWorkspace | NextWorkspace) {
            "Desktop || (Desktop > (Input && mode != editor))"
        } else if reserved_for_terminal(action, mac) {
            "Desktop && !Terminal"
        } else {
            "Desktop"
        };
        keys.push(KeyBinding::new(
            if mac { apple } else { other },
            action,
            Some(context),
        ));
        if cfg!(target_os = "linux") && !mac {
            let alternate = match action {
                PreviousWorkspace => "ctrl-alt-pageup",
                NextWorkspace => "ctrl-alt-pagedown",
                Bots => "ctrl-shift-pageup",
                Code => "ctrl-shift-pagedown",
                _ => continue,
            };
            keys.push(KeyBinding::new(alternate, action, Some(context)));
        }
    }
    if mac {
        keys.push(KeyBinding::new("cmd-shift-k", Palette, Some("Desktop")));
    }
    keys
}

fn reserved_for_terminal(command: Command, mac: bool) -> bool {
    match command {
        Palette => true,
        NewChat | NewTab | Close | ToggleSidebar | Find | Back | Forward | Split(Right) => !mac,
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn linux_page_keys_follow_the_same_navigation_rules_as_the_arrow_shortcuts() {
        use gpui::{KeyContext, Keymap, Keystroke};
        for mac in [true, false] {
            let map = Keymap::new(bindings(mac));
            for (alternate, arrow, command) in [
                ("ctrl-alt-pageup", "ctrl-alt-up", PreviousWorkspace),
                ("ctrl-alt-pagedown", "ctrl-alt-down", NextWorkspace),
                ("ctrl-shift-pageup", "ctrl-alt-left", Bots),
                ("ctrl-shift-pagedown", "ctrl-alt-right", Code),
            ] {
                for names in [
                    &["Root"][..],
                    &["Root", "Desktop"],
                    &["Root", "Desktop Runner"],
                    &["Root", "Desktop", "BrowserPane"],
                    &["Root", "Desktop", "Input mode=multiLine"],
                ] {
                    let stack: Vec<_> = names
                        .iter()
                        .map(|name| KeyContext::parse(name).unwrap())
                        .collect();
                    let bound = |chord| {
                        map.bindings_for_input(&[Keystroke::parse(chord).unwrap()], &stack)
                            .0
                            .iter()
                            .any(|entry| entry.action().partial_eq(&command))
                    };
                    assert_eq!(
                        bound(alternate),
                        !mac && cfg!(target_os = "linux") && bound(arrow),
                        "{alternate} {names:?}"
                    );
                    for scroll in ["pageup", "shift-pageup", "ctrl-pagedown", "alt-pageup"] {
                        assert!(!bound(scroll));
                    }
                }
            }
        }
    }

    #[test]
    fn runner_shortcuts_preserve_chat_search_navigation_and_local_tabs() {
        use super::context::{Pane, Surface};
        use gpui::{KeyContext, Keymap, Keystroke};
        for mac in [true, false] {
            let map = Keymap::new(bindings(mac));
            let bound = |runner, key: &'static str, action: Command| {
                let state = State {
                    surface: Surface::Desk,
                    runner,
                    pane: Pane::Chat,
                    ..State::default()
                };
                let context = KeyContext::parse(state.key_context()).unwrap();
                let chord = Keystroke::parse(key).unwrap();
                map.bindings_for_input(&[chord], &[context])
                    .0
                    .iter()
                    .any(|binding| binding.action().partial_eq(&action))
            };
            let bots = if mac { "cmd-alt-left" } else { "ctrl-alt-left" };
            assert!(bound(false, bots, Bots));
            assert!(!bound(true, bots, Bots));
            for (apple, other, action) in [
                ("cmd-shift-a", "ctrl-shift-a", Archive),
                ("cmd-n", "ctrl-n", NewChat),
                ("cmd-t", "ctrl-t", NewTab),
                ("cmd-g", "ctrl-g", FindNext),
                ("cmd-alt-down", "ctrl-alt-down", NextWorkspace),
            ] {
                assert!(bound(true, if mac { apple } else { other }, action));
            }
        }
    }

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
    fn command_palette_and_editor_preview_use_distinct_shortcuts_in_the_combined_keymap() {
        use gpui::{KeyContext, Keymap, Keystroke};
        for (mac, palette, preview, find) in [
            (true, ["cmd-k", "cmd-shift-k"], "cmd-shift-p", "cmd-f"),
            (false, ["ctrl-k", "ctrl-shift-p"], "ctrl-shift-m", "ctrl-f"),
        ] {
            let mut map = Keymap::new(bindings(mac));
            map.add_bindings(desktop_inspector::keyboard::bindings(mac));
            let contexts = [
                "Desktop",
                "ActiveFile",
                "InspectorText",
                "Input mode=editor",
            ]
            .map(|name| KeyContext::parse(name).unwrap());
            for depth in [3, 4] {
                let resolve = |chord| {
                    map.bindings_for_input(&[Keystroke::parse(chord).unwrap()], &contexts[..depth])
                        .0
                };
                for chord in palette {
                    let command = resolve(chord);
                    assert!(command[0].action().partial_eq(&Palette), "{chord}");
                    assert!(!command.iter().any(|b| {
                        b.action()
                            .partial_eq(&desktop_inspector::Document::TogglePreview)
                    }));
                }
                assert!(
                    resolve(preview)[0]
                        .action()
                        .partial_eq(&desktop_inspector::Document::TogglePreview)
                );
                assert!(resolve(find)[0].action().partial_eq(&input::Search));
            }
        }
    }

    #[test]
    fn terminal_focus_leaves_only_the_alternate_palette_shortcut_on_the_desktop() {
        use gpui::{KeyContext, Keymap, Keystroke};
        let layers = ["Root", "Desktop", "Terminal"].map(|name| KeyContext::parse(name).unwrap());
        for (mac, primary, alternate) in [
            (true, "cmd-k", "cmd-shift-k"),
            (false, "ctrl-k", "ctrl-shift-p"),
        ] {
            let map = Keymap::new(bindings(mac));
            let resolve = |chord, depth| {
                map.bindings_for_input(&[Keystroke::parse(chord).unwrap()], &layers[..depth])
                    .0
            };
            assert!(resolve(primary, 2)[0].action().partial_eq(&Palette));
            assert!(resolve(primary, 3).is_empty(), "{primary}");
            assert!(resolve(alternate, 1).is_empty(), "{alternate}");
            for depth in [2, 3] {
                assert!(resolve(alternate, depth)[0].action().partial_eq(&Palette));
            }
        }
    }

    #[test]
    fn terminal_control_chords_belong_to_the_shell_and_modified_shortcuts_reach_the_window() {
        use gpui::{KeyContext, Keymap, Keystroke};
        let map = Keymap::new(bindings(false));
        let layers = ["Root", "Desktop", "Terminal"].map(|name| KeyContext::parse(name).unwrap());
        let resolve = |chord, depth| {
            map.bindings_for_input(&[Keystroke::parse(chord).unwrap()], &layers[..depth])
                .0
        };
        for chord in [
            "ctrl-w", "ctrl-d", "ctrl-q", "ctrl-t", "ctrl-b", "ctrl-f", "ctrl-n", "ctrl-[",
            "ctrl-]", "f11",
        ] {
            assert!(!resolve(chord, 2).is_empty(), "{chord} needed on desktop");
            assert!(
                resolve(chord, 3).is_empty(),
                "{chord} intercepted inside terminal"
            );
        }
        for (chord, command) in [
            ("ctrl-shift-w", Close),
            ("ctrl-2", SelectTab(1)),
            ("ctrl-shift-d", Split(Down)),
            ("ctrl-alt-b", ToggleInspector),
        ] {
            for depth in [2, 3] {
                assert!(resolve(chord, depth)[0].action().partial_eq(&command));
            }
        }
    }

    #[test]
    fn navigation_wins_over_the_editor_indent_keys_only_in_desktop_content() {
        use gpui::{KeyContext, Keymap, Keystroke};
        for mac in [true, false] {
            let (back, forward) = if mac {
                ("cmd-[", "cmd-]")
            } else {
                ("ctrl-[", "ctrl-]")
            };
            let mut keys = vec![
                KeyBinding::new(back, input::Outdent, Some("Input")),
                KeyBinding::new(forward, input::Indent, Some("Input")),
            ];
            keys.extend(bindings(mac));
            let map = Keymap::new(keys);
            let resolve = |names: &[&str], chord| {
                let stack = names
                    .iter()
                    .map(|name| KeyContext::parse(name).unwrap())
                    .collect::<Vec<_>>();
                map.bindings_for_input(&[Keystroke::parse(chord).unwrap()], &stack)
                    .0
            };
            for (chord, action) in [(back, Back), (forward, Forward)] {
                for context in ["Input mode=editor", "Input mode=multiLine", "Input"] {
                    let matched =
                        resolve(&["Root", "Desktop ActiveFile", "Document", context], chord);
                    assert!(matched[0].action().partial_eq(&action), "{context} {chord}");
                }
                assert!(
                    !resolve(&["Root", "Input"], chord)[0]
                        .action()
                        .partial_eq(&action)
                );
                assert!(
                    resolve(
                        &[
                            "Root",
                            "Desktop",
                            if mac { "BrowserPane" } else { "Terminal" }
                        ],
                        chord
                    )
                    .is_empty()
                );
            }
        }
    }
}
