use super::*;

#[test]
fn mac_shell_editing_uses_exact_modifiers_and_leaves_workspace_shortcuts_alone() {
    for (name, data) in [
        ("cmd-left", "\x01"),
        ("cmd-right", "\x05"),
        ("cmd-backspace", "\x15"),
        ("alt-left", "\x1bb"),
        ("alt-right", "\x1bf"),
    ] {
        let key = Keystroke::parse(name).unwrap();
        assert!(
            matches!(shortcut(&key, true, false), Some(Command::Input(bytes)) if bytes == data),
            "{name}"
        );
        assert!(shortcut(&key, false, false).is_none());
    }
    for name in [
        "cmd-[",
        "cmd-]",
        "cmd-t",
        "cmd-d",
        "cmd-alt-left",
        "cmd-f",
        "cmd-j",
    ] {
        assert!(
            shortcut(&Keystroke::parse(name).unwrap(), true, false).is_none(),
            "{name}"
        );
    }
    let key = Keystroke::parse("cmd-j").unwrap();
    assert!(matches!(
        shortcut(&key, true, true),
        Some(Command::Local(Local::ScrollToSelection))
    ));
}

#[test]
fn prompt_keys_are_separate_from_scrollback_bounds_and_tui_arrow_keys() {
    use crate::screen::Prompt;
    for (mac, name, prompt) in [
        (true, "cmd-up", Prompt::Previous),
        (true, "cmd-shift-down", Prompt::Next),
        (false, "ctrl-shift-up", Prompt::Previous),
        (false, "ctrl-shift-down", Prompt::Next),
    ] {
        let key = Keystroke::parse(name).unwrap();
        assert!(
            matches!(shortcut(&key, mac, false), Some(Command::Local(Local::Prompt(p,1))) if p == prompt),
            "{name}"
        );
    }
    assert!(matches!(
        shortcut(&Keystroke::parse("cmd-home").unwrap(), true, false),
        Some(Command::Local(Local::Scroll(Scroll::Top)))
    ));
    assert!(shortcut(&Keystroke::parse("up").unwrap(), true, false).is_none());
}

#[test]
fn shift_arrows_go_to_the_application_unless_there_is_a_selection() {
    let key = Keystroke::parse("shift-up").unwrap();
    for mac in [true, false] {
        assert!(shortcut(&key, mac, false).is_none());
        assert_eq!(
            encode(&key, TermMode::NONE, Phase::Press, false).as_deref(),
            Some("\x1b[1;2A")
        );
        assert!(matches!(
            shortcut(&key, mac, true),
            Some(Command::Local(Local::Adjust(Adjustment::Up)))
        ));
    }
}

#[test]
fn shell_keys_distinguish_text_control_application_and_navigation_modes() {
    for (key, mode, sequence) in [
        ("a", TermMode::NONE, None),
        ("ctrl-c", TermMode::NONE, Some("\x03")),
        ("ctrl-k", TermMode::NONE, Some("\x0b")),
        ("ctrl-p", TermMode::NONE, Some("\x10")),
        ("ctrl-space", TermMode::NONE, Some("\0")),
        ("ctrl-[", TermMode::NONE, Some("\x1b")),
        ("ctrl-/", TermMode::NONE, Some("\x1f")),
        ("enter", TermMode::NONE, Some("\r")),
        ("shift-enter", TermMode::NONE, Some("\x1b[27;2;13~")),
        ("ctrl-enter", TermMode::NONE, Some("\x1b[27;5;13~")),
        ("alt-enter", TermMode::NONE, Some("\x1b\r")),
        ("ctrl-tab", TermMode::NONE, Some("\x1b[27;5;9~")),
        ("alt-shift-tab", TermMode::NONE, Some("\x1b[27;4;9~")),
        ("ctrl-escape", TermMode::NONE, Some("\x1b[27;5;27~")),
        ("ctrl-shift-x", TermMode::NONE, Some("\x1b[120;6u")),
        ("ctrl-9", TermMode::NONE, Some("9")),
        ("shift-tab", TermMode::NONE, Some("\x1b[Z")),
        ("backspace", TermMode::NONE, Some("\x7f")),
        ("up", TermMode::NONE, Some("\x1b[A")),
        ("up", TermMode::APP_CURSOR, Some("\x1bOA")),
        ("ctrl-right", TermMode::APP_CURSOR, Some("\x1b[1;5C")),
        ("ctrl-delete", TermMode::NONE, Some("\x1b[3;5~")),
        ("f1", TermMode::NONE, Some("\x1bOP")),
        ("shift-f12", TermMode::NONE, Some("\x1b[24;2~")),
    ] {
        let stroke = Keystroke::parse(key).unwrap();
        assert_eq!(
            encode(&stroke, mode, Phase::Press, false).as_deref(),
            sequence,
            "{key}"
        );
        assert_eq!(encode(&stroke, mode, Phase::Release, false), None);
    }
}

#[test]
fn kitty_disambiguates_control_keys_and_reports_repeat_and_release() {
    let mode = TermMode::DISAMBIGUATE_ESC_CODES | TermMode::REPORT_EVENT_TYPES;
    let key = Keystroke::parse("ctrl-i").unwrap();
    assert_eq!(
        encode(&key, mode, Phase::Press, false).unwrap(),
        "\x1b[105;5u"
    );
    assert_eq!(
        encode(&key, mode, Phase::Repeat, false).unwrap(),
        "\x1b[105;5:2u"
    );
    assert_eq!(
        encode(&key, mode, Phase::Release, false).unwrap(),
        "\x1b[105;5:3u"
    );
    let tab = Keystroke::parse("tab").unwrap();
    assert_eq!(encode(&tab, mode, Phase::Press, false).unwrap(), "\t");
    let shifted = Keystroke::parse("shift-tab").unwrap();
    assert_eq!(
        encode(&shifted, mode, Phase::Press, false).as_deref(),
        Some("\x1b[9;2u")
    );
    assert_eq!(encode(&shifted, mode, Phase::Release, false), None);
}

#[test]
fn kitty_navigation_and_extended_function_keys_use_distinct_codes() {
    let mode = TermMode::REPORT_EVENT_TYPES | TermMode::APP_CURSOR;
    for (key, press, release) in [
        ("up", "\x1b[A", "\x1b[1;1:3A"),
        ("f3", "\x1b[13~", "\x1b[13;1:3~"),
        ("shift-f13", "\x1b[57376;2u", "\x1b[57376;2:3u"),
        ("f35", "\x1b[57398u", "\x1b[57398;1:3u"),
    ] {
        let stroke = Keystroke::parse(key).unwrap();
        assert_eq!(
            encode(&stroke, mode, Phase::Press, false).as_deref(),
            Some(press),
            "{key}"
        );
        assert_eq!(
            encode(&stroke, mode, Phase::Release, false).as_deref(),
            Some(release),
            "{key}"
        );
    }
}

#[test]
fn kitty_reports_associated_text_only_on_text_producing_events() {
    let mode = TermMode::KITTY_KEYBOARD_PROTOCOL;
    let mut key = Keystroke::parse("a").unwrap();
    key.key_char = Some("a".into());
    assert_eq!(
        encode(&key, mode, Phase::Press, false).as_deref(),
        Some("\x1b[97;;97u")
    );
    key.modifiers.shift = true;
    key.key_char = Some("A".into());
    assert_eq!(
        encode(&key, mode, Phase::Repeat, false).as_deref(),
        Some("\x1b[97:65;2:2;65u")
    );
    assert_eq!(
        encode(&key, mode, Phase::Release, false).as_deref(),
        Some("\x1b[97:65;2:3u")
    );
}

#[test]
fn terminal_shortcuts_win_only_when_the_terminal_owns_focus() {
    use gpui::{KeyContext, Keymap};
    let contexts = [
        KeyContext::parse("Root").unwrap(),
        KeyContext::parse("Desktop").unwrap(),
        KeyContext::parse("Terminal").unwrap(),
    ];
    for mac in [true, false] {
        let palette = if mac { "cmd-shift-k" } else { "ctrl-shift-p" };
        let mut map = Keymap::new(vec![
            KeyBinding::new("tab", input::Cut, Some("Root")),
            KeyBinding::new("shift-tab", input::Cut, Some("Root")),
            KeyBinding::new("ctrl-c", input::Copy, Some("Root")),
            KeyBinding::new("cmd-k", input::Cut, Some("Desktop")),
            KeyBinding::new(palette, input::Cut, Some("Desktop")),
            KeyBinding::new("cmd-t", input::Cut, Some("Desktop")),
            KeyBinding::new("ctrl-shift-a", input::Cut, Some("Desktop")),
        ]);
        map.add_bindings(bindings(mac));
        let resolve = |key, depth| {
            map.bindings_for_input(&[Keystroke::parse(key).unwrap()], &contexts[..depth])
                .0
        };
        for key in ["tab", "shift-tab"] {
            assert!(resolve(key, 3).is_empty());
            assert!(!resolve(key, 2).is_empty());
        }
        assert!(resolve(palette, 3)[0].action().partial_eq(&input::Cut));
        if mac {
            assert!(
                resolve("cmd-shift-v", 3)[0]
                    .action()
                    .partial_eq(&PasteSelection)
            );
            assert!(resolve("cmd-v", 3)[0].action().partial_eq(&input::Paste));
            assert!(resolve("cmd-shift-=", 3)[0].action().partial_eq(&Zoom::In));
            assert!(resolve("cmd--", 3)[0].action().partial_eq(&Zoom::Out));
            assert!(resolve("cmd-0", 3)[0].action().partial_eq(&Zoom::Reset));
            assert!(resolve("cmd-k", 3)[0].action().partial_eq(&Clear));
            assert!(resolve("cmd-k", 2)[0].action().partial_eq(&input::Cut));
            assert!(resolve("cmd-t", 3)[0].action().partial_eq(&input::Cut));
        } else {
            assert!(resolve("ctrl-k", 3).is_empty());
            assert!(resolve("ctrl-p", 3).is_empty());
            assert!(resolve("ctrl-shift-k", 3)[0].action().partial_eq(&Clear));
            assert!(
                resolve("shift-insert", 3)[0]
                    .action()
                    .partial_eq(&PasteSelection)
            );
            assert!(
                resolve("ctrl-shift-v", 3)[0]
                    .action()
                    .partial_eq(&input::Paste)
            );
            assert!(resolve("ctrl-+", 3)[0].action().partial_eq(&Zoom::In));
            assert!(resolve("ctrl--", 3)[0].action().partial_eq(&Zoom::Out));
            assert!(resolve("ctrl-0", 3)[0].action().partial_eq(&Zoom::Reset));
            assert!(resolve("ctrl-c", 3).is_empty());
            assert!(
                resolve("ctrl-shift-c", 3)[0]
                    .action()
                    .partial_eq(&input::Copy)
            );
            assert!(
                resolve("ctrl-shift-a", 3)[0]
                    .action()
                    .partial_eq(&input::SelectAll)
            );
        }
    }
}

#[test]
fn kitty_releases_only_keys_that_went_to_this_terminal() {
    let mut keyboard = Keyboard::default();
    let mode = TermMode::KITTY_KEYBOARD_PROTOCOL;
    let key = Keystroke::parse("ctrl-c").unwrap();
    let local = Keystroke::parse("ctrl-shift-c").unwrap();
    assert!(keyboard.release(&local, mode).is_none());
    assert_eq!(
        keyboard.press(&key, mode, Phase::Press).as_deref(),
        Some("\x1b[99;5u")
    );
    assert_eq!(
        keyboard.press(&key, mode, Phase::Repeat).as_deref(),
        Some("\x1b[99;5:2u")
    );
    assert_eq!(
        keyboard.release(&key, mode).as_deref(),
        Some("\x1b[99;5:3u")
    );
    assert!(keyboard.release(&key, mode).is_none());
}

#[test]
fn kitty_blur_releases_held_keys_before_modifiers_once() {
    let mut keyboard = Keyboard::default();
    let mode = TermMode::REPORT_ALL_KEYS_AS_ESC | TermMode::REPORT_EVENT_TYPES;
    let ctrl = Modifiers::control();
    assert_eq!(
        keyboard.modifiers(ctrl, false, mode, None).as_deref(),
        Some("\x1b[57442;5u")
    );
    assert!(keyboard.modifiers(ctrl, false, mode, None).is_none());
    let key = Keystroke::parse("ctrl-x").unwrap();
    keyboard.press(&key, mode, Phase::Press);
    keyboard.press(&key, mode, Phase::Repeat);
    assert_eq!(
        keyboard.release_all(mode).as_deref(),
        Some("\x1b[120;5:3u\x1b[57442;1:3u")
    );
    assert!(keyboard.release(&key, mode).is_none());
    assert!(
        keyboard
            .modifiers(Modifiers::none(), false, mode, None)
            .is_none()
    );
    assert!(keyboard.release_all(mode).is_none());
}

#[test]
fn kitty_only_reports_modifiers_when_requested_and_never_releases_a_key_held_before_focus() {
    let mut keyboard = Keyboard::default();
    let basic = TermMode::REPORT_EVENT_TYPES;
    let all = basic | TermMode::REPORT_ALL_KEYS_AS_ESC;
    assert!(
        keyboard
            .modifiers(Modifiers::shift(), false, basic, None)
            .is_none()
    );
    assert!(
        keyboard
            .modifiers(Modifiers::none(), false, all, None)
            .is_none()
    );
    assert_eq!(
        keyboard
            .modifiers(Modifiers::alt(), false, all, None)
            .as_deref(),
        Some("\x1b[57443;3u")
    );
    assert_eq!(
        keyboard
            .modifiers(Modifiers::none(), false, all, None)
            .as_deref(),
        Some("\x1b[57443;1:3u")
    );
    assert_eq!(
        keyboard
            .modifiers(Modifiers::none(), true, all, None)
            .as_deref(),
        Some("\x1b[57358;65u")
    );
    let key = Keystroke::parse("a").unwrap();
    assert_eq!(
        keyboard.press(&key, all, Phase::Press).as_deref(),
        Some("\x1b[97;65u")
    );
}

#[test]
fn kitty_pairs_right_option_with_its_release_even_after_the_native_side_is_gone() {
    let mode = TermMode::REPORT_ALL_KEYS_AS_ESC | TermMode::REPORT_EVENT_TYPES;
    let mut keyboard = Keyboard::default();
    for blur in [false, true] {
        assert_eq!(
            keyboard
                .modifiers(Modifiers::alt(), false, mode, Some(OptionSide::Right))
                .as_deref(),
            Some("\x1b[57449;3u")
        );
        let release = if blur {
            keyboard.release_all(mode)
        } else {
            keyboard.modifiers(Modifiers::none(), false, mode, None)
        };
        assert_eq!(release.as_deref(), Some("\x1b[57449;1:3u"));
        assert!(keyboard.release_all(mode).is_none());
    }
}

#[test]
fn kitty_key_up_keeps_the_shifted_character_when_the_platform_omits_text() {
    let mut keyboard = Keyboard::default();
    let mode = TermMode::KITTY_KEYBOARD_PROTOCOL;
    let mut key = Keystroke::parse("shift-a").unwrap();
    key.key_char = Some("A".into());
    keyboard.press(&key, mode, Phase::Press);
    key.key_char = None;
    assert_eq!(
        keyboard.release(&key, mode).as_deref(),
        Some("\x1b[97:65;2:3u")
    );
    let menu = Keystroke::parse("menu").unwrap();
    assert_eq!(
        keyboard.press(&menu, mode, Phase::Press).as_deref(),
        Some("\x1b[57363u")
    );
    assert_eq!(
        keyboard.release(&menu, mode).as_deref(),
        Some("\x1b[57363;1:3u")
    );
}
