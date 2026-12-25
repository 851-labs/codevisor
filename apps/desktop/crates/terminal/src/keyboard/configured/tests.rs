mod sequence;
mod tables;

use super::*;
use crate::{
    keyboard::{Keyboard, platform::Platform},
    screen::{Prompt, Screen},
    settings::Settings,
    tests::viewport,
};
use alacritty_terminal::term::TermMode;

fn down(key: &'static str) -> KeyDownEvent {
    KeyDownEvent {
        keystroke: Keystroke::parse(key).unwrap(),
        is_held: false,
        prefer_character_input: false,
    }
}

#[test]
fn layered_bindings_replace_prior_chords_and_keep_payloads_private() {
    let mut settings = Settings::parse(
        "keybind = control+opt+F6=text:local-private-text\nkeybind=command+arrow_up=scroll_to_top",
    );
    let event = down("ctrl-alt-f6");
    assert_eq!(
        settings.bindings.resolve(&event, false, true),
        Some(&Action::Send("local-private-text".into()))
    );
    assert!(!format!("{settings:?}").contains("local-private-text"));
    settings.overlay("keybind=\"alt+ctrl+f6=text:second=value\"\nkeybind=super+Up=ignore");
    settings.overlay_theme("keybind=ctrl+alt+f6=paste_from_clipboard");
    assert_eq!(
        settings.bindings.resolve(&event, false, true),
        Some(&Action::Send("second=value".into()))
    );
    assert_eq!(
        settings.bindings.resolve(&down("cmd-up"), false, true),
        Some(&Action::Ignore)
    );
    assert_eq!(
        settings
            .bindings
            .resolve(&down("cmd-shift-up"), false, true),
        None
    );
    assert_eq!(settings.bindings.len(), 2);
    settings.overlay("keybind=ctrl+alt+f6=unbind");
    assert_eq!(
        settings.bindings.resolve(&event, false, true),
        Some(&Action::Unbind)
    );
    settings.overlay("keybind=clear\nkeybind=f2=reload_config");
    assert_eq!(
        settings.bindings.resolve(&down("cmd-up"), false, true),
        Some(&Action::Unbind)
    );
    assert_eq!(
        settings.bindings.resolve(&down("f2"), false, true),
        Some(&Action::Reload)
    );
    settings.overlay("keybind=");
    assert_eq!(settings, Settings::default());
}

#[test]
fn no_global_prefix_or_workspace_override_is_accepted() {
    let mut bindings = Bindings::default();
    for invalid in [
        "global:ctrl+a=ignore",
        "all:ctrl+a=ignore",
        "cmd+[=text:a",
        "cmd+bracket_right=ignore",
        "super+k=ignore",
        "ctrl+a>>ctrl+b=ignore",
        "ctrl+a>=ignore",
        ">ctrl+a=ignore",
        "global:ctrl+a>ctrl+b=ignore",
        "ctrl+a>cmd+k=ignore",
        "ctrl+a>ctrl+fn+x=ignore",
        "copy/global:ctrl+a=ignore",
        "copy/chain=ignore",
        "copy/ctrl+a=unsupported_action",
        "ctrl+control+a=ignore",
        "ctrl+fn+x=ignore",
        "ctrl++=ignore",
        "ctrl+q=quit",
        "ctrl+g=new_tab",
        "ctrl+v=run_command:hello",
        "ctrl+f=text:line\nsecond",
        "ctrl+left=copy_to_clipboard:html",
    ] {
        bindings.apply(invalid);
        assert_eq!(bindings, Bindings::default(), "{invalid}");
    }
}

#[test]
fn invalid_updates_cannot_replace_a_valid_binding_or_exhaust_the_table() {
    let mut bindings = Bindings::default();
    bindings.apply("f1=ignore");
    bindings.apply(&format!("f1=text:{}", "x".repeat(MAX_BINDING_BYTES)));
    bindings.apply("f1=text:\\xAB");
    bindings.apply("f1=scroll_page_lines:-2147483648");
    bindings.apply("f1=jump_to_prompt:32767");
    bindings.apply("f1=set_font_size:NaN");
    assert_eq!(
        bindings.resolve(&down("f1"), false, true),
        Some(&Action::Ignore)
    );
    for n in 0..MAX_BINDINGS {
        let ch = char::from_u32(0x4e00 + n as u32).unwrap();
        bindings.apply(&format!("ctrl+{ch}=ignore"));
    }
    assert_eq!(bindings.len(), MAX_BINDINGS);
    bindings.apply("f1=select_all");
    bindings.apply("f2=select_all");
    assert_eq!(
        bindings.resolve(&down("f1"), false, true),
        Some(&Action::SelectAll)
    );
    assert_eq!(bindings.resolve(&down("f2"), false, true), None);
}

#[test]
fn text_preserves_utf8_control_codes_and_escaped_delimiters() {
    for (source, expected) in [
        (r"text:\x1b[1;5C", "\x1b[1;5C"),
        (r#"text:echo \"a\\b\"\r\n"#, "echo \"a\\b\"\r\n"),
        (r"text:界\xC3\xA9\u{1f340}", "界é🍀"),
        ("csi:1;5D", "\x1b[1;5D"),
        ("esc:b", "\x1bb"),
    ] {
        assert_eq!(Action::parse(source), Some(Action::Send(expected.into())));
    }
    for invalid in [
        r"text:\",
        r"text:\q",
        r"text:\x",
        r"text:\xG1",
        r"text:\u{}",
        r"text:\u{1234567}",
        r"text:\u{d800}",
        r"text:\u1234",
        r"text:\u{0001",
        "csi:",
        "esc:",
        "text:",
        "ignore:bad",
        "jump_to_prompt:0",
        "increase_font_size:inf",
        "scroll_page_fractional:NaN",
    ] {
        assert_eq!(Action::parse(invalid), None, "{invalid}");
    }
    assert!(!Action::parse(r"text:hello\n").unwrap().repeatable());
    assert!(!Action::Paste.repeatable());
    assert!(Action::parse("esc:b").unwrap().repeatable());
}

#[test]
fn native_input_and_copy_without_selection_still_reach_the_normal_handler() {
    let settings = Settings::parse(
        "keybind=ctrl+alt+q=ignore\nkeybind=a=text:b\nkeybind=performable:ctrl+c=copy_to_clipboard\nkeybind=performable:f5=paste_from_clipboard",
    );
    let mut altgr = down("ctrl-alt-q->@");
    altgr.prefer_character_input = true;
    let bindings = &settings.bindings;
    assert_eq!(bindings.resolve(&altgr, false, true), None);
    assert_eq!(bindings.resolve(&down("a"), false, true), None);
    assert_eq!(
        bindings.resolve(&down("a->a"), false, true),
        Some(&Action::Send("b".into()))
    );
    let copy = down("ctrl-c");
    assert_eq!(bindings.resolve(&copy, true, false), Some(&Action::Copy));
    assert_eq!(bindings.resolve(&copy, false, true), None);
    assert!(
        matches!(Keyboard::default().route(&copy,TermMode::NONE,Platform::Other,false),Some(Command::Input(data)) if data=="\x03")
    );
    assert_eq!(bindings.resolve(&down("f5"), false, false), None);
    assert_eq!(
        bindings.resolve(&down("f5"), true, true),
        Some(&Action::Paste)
    );
}

#[test]
fn unbinding_an_arrow_uses_the_raw_key_and_kitty_release() {
    let settings = Settings::parse("keybind=alt+left=unbind");
    let mode = TermMode::KITTY_KEYBOARD_PROTOCOL;
    let mut keyboard = Keyboard::default();
    let event = down("alt-left");
    assert_eq!(
        settings.bindings.resolve(&event, false, true),
        Some(&Action::Unbind)
    );
    let platform = Platform::Mac {
        option_as_alt: true,
    };
    assert!(
        matches!(keyboard.raw_key(&event,mode,platform),Some(Command::Input(data)) if data=="\x1b[1;3D")
    );
    assert_eq!(
        keyboard.release(&event.keystroke, mode).as_deref(),
        Some("\x1b[1;3:3D")
    );
    assert_eq!(keyboard.release(&event.keystroke, mode), None);
}

#[test]
fn scroll_direction_matches_ghostty_and_prompt_counts_stop_at_retained_history() {
    assert!(matches!(ScrollBy::Lines(-7).scroll(16), Scroll::Delta(7)));
    assert!(matches!(ScrollBy::Pages(0.5).scroll(16), Scroll::Delta(-8)));
    let mut screen = Screen::new(viewport());
    screen.write(
        b"\x1b]133;A\x07A\r\n\x1b]133;A\x07B\r\n\x1b]133;A\x07C\r\nD\r\nE\r\nF",
        false,
        false,
    );
    for (jump, expected) in [(-2, 'B'), (-3, 'A'), (2, 'C')] {
        let Some(Action::Jump(direction, count)) = Action::parse(&format!("jump_to_prompt:{jump}"))
        else {
            panic!("missing jump")
        };
        assert_eq!(
            direction,
            if jump > 0 {
                Prompt::Next
            } else {
                Prompt::Previous
            }
        );
        screen.local(Local::Prompt(direction, count));
        assert_eq!(screen.snapshot().cells[0].c, expected);
    }
}

#[test]
fn quoted_bindings_preserve_trailing_spaces_at_the_shell_prompt() {
    let settings =
        Settings::parse("keybind = \"ctrl+shift+y=text:echo \"\nkeybind = \"alt+f7=text:  \"");
    for (key, expected) in [("ctrl-shift-y", "echo "), ("alt-f7", "  ")] {
        assert_eq!(
            settings.bindings.resolve(&down(key), false, true),
            Some(&Action::Send(expected.into()))
        );
    }
}

#[test]
fn a_matching_prefix_waits_while_its_unbound_sibling_releases_the_keys() {
    let mut bindings = Bindings::default();
    bindings.apply("ctrl+a=ignore");
    bindings.apply("ctrl+a>n=text:one");
    bindings.apply("ctrl+a>p=text:two");
    bindings.apply("ctrl+a>n=unbind");
    assert_ne!(
        bindings.resolve(&down("ctrl-a"), false, true),
        Some(&Action::Ignore)
    );
    assert_eq!(bindings.len(), 1);
    bindings.apply("ctrl+a>p=unbind");
    assert_eq!(bindings.resolve(&down("ctrl-a"), false, true), None);
    assert_eq!(bindings.len(), 0);
}

#[test]
fn binding_an_existing_prefix_replaces_its_entire_sequence() {
    let mut bindings = Bindings::default();
    bindings.apply("ctrl+a>n=text:one");
    bindings.apply("ctrl+a>ctrl+b>f6=text:two");
    assert_eq!(bindings.len(), 2);
    bindings.apply("ctrl+a=clear_screen");
    assert_eq!(bindings.len(), 1);
    assert_eq!(
        bindings.resolve(&down("ctrl-a"), false, true),
        Some(&Action::Clear)
    );
    bindings.apply("ctrl+a>n=unbind");
    assert_eq!(
        bindings.resolve(&down("ctrl-a"), false, true),
        Some(&Action::Clear)
    );
}
