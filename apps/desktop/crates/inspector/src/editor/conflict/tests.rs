use super::{Choice, ReviewKey, SharedBuffer, conflict_at, deliberate_click, focus_shortcut};
use crate::editor::media::file_snapshot;
use gpui::{
    ClickEvent, KeyDownEvent, Keystroke, Modifiers, MouseButton, MouseClickEvent, TouchClickEvent,
    px,
};
use gpui_component::input::Rope;

const PATH: &str = "/work/notes.md";

fn key(stroke: &'static str, is_held: bool) -> KeyDownEvent {
    KeyDownEvent {
        keystroke: Keystroke::parse(stroke).unwrap(),
        is_held,
        prefer_character_input: false,
    }
}

fn conflicted() -> SharedBuffer {
    let mut file = SharedBuffer::default();
    let base = file_snapshot(PATH, "base", Some("original"));
    file.receive(None, Ok(Some(base)), false);
    file.edit(Rope::from("local"), &[]);
    let latest = file_snapshot(PATH, "first", Some("machine"));
    file.receive(file.buffer.version(), Ok(Some(latest)), false);
    file
}

#[test]
fn a_review_expires_on_either_version_change_or_resolution_in_another_pane() {
    let mut file = conflicted();
    let revision = file.revision;
    assert!(conflict_at(&file, "first", revision).is_some());

    let next = file_snapshot(PATH, "second", Some("updated"));
    file.receive(file.buffer.version(), Ok(Some(next)), false);
    assert_eq!(file.revision, revision);
    assert!(conflict_at(&file, "first", revision).is_none());
    assert!(conflict_at(&file, "second", revision).is_some());

    file.edit(Rope::from("edited in another pane"), &[]);
    assert!(conflict_at(&file, "second", revision).is_none());
    let current = file.revision;
    assert!(conflict_at(&file, "second", current).is_some());

    file.resolve(true);
    assert_eq!(file.revision, current);
    assert!(conflict_at(&file, "second", current).is_none());
}

#[test]
fn a_permission_change_at_the_same_version_blocks_overwrite_but_allows_discard() {
    let mut file = conflicted();
    let revision = file.revision;
    let latest = conflict_at(&file, "first", revision).unwrap();
    assert!(Choice::Keep.disabled_reason(latest, true).is_none());
    assert!(Choice::Machine.disabled_reason(latest, false).is_some());
    assert!(Choice::Keep.disabled_reason(latest, false).is_some());
    assert!(Choice::Cancel.disabled_reason(latest, false).is_none());

    let mut readonly = latest.clone();
    readonly.writable = false;
    let binary = file_snapshot(PATH, "first", None);
    for update in [readonly, binary] {
        file.receive(file.buffer.version(), Ok(Some(update)), false);
        let latest = conflict_at(&file, "first", revision).unwrap();
        assert!(Choice::Machine.disabled_reason(latest, true).is_none());
        assert!(Choice::Keep.disabled_reason(latest, true).is_some());
    }
}

#[test]
fn the_entry_shortcut_leaves_editor_keys_and_modifier_chords_alone() {
    assert!(focus_shortcut(&key("f6", false)));
    assert!(!focus_shortcut(&key("f6", true)));
    for stroke in ["shift-f6", "cmd-f6", "tab", "shift-tab", "enter", "space"] {
        assert!(!focus_shortcut(&key(stroke, false)), "{stroke}");
    }
}

#[test]
fn the_review_cancels_on_escape_and_leaves_activation_to_the_focused_button() {
    let command = |stroke, held| ReviewKey::resolve(&key(stroke, held));
    assert_eq!(command("escape", false), Some(ReviewKey::Cancel));
    for stroke in [
        "enter",
        "space",
        "cmd-enter",
        "shift-escape",
        "tab",
        "shift-tab",
    ] {
        assert_eq!(command(stroke, false), None, "{stroke}");
    }
    for stroke in ["enter", "space", "escape"] {
        assert_eq!(command(stroke, true), Some(ReviewKey::SuppressRepeat));
    }
}

#[test]
fn keyboard_scrolling_keeps_both_ends_of_a_long_comparison_reachable() {
    for (stroke, expected) in [
        ("up", -24.),
        ("down", -56.),
        ("pageup", 0.),
        ("pagedown", -120.),
        ("home", 0.),
        ("end", -150.),
    ] {
        let Some(ReviewKey::Scroll(step)) = ReviewKey::resolve(&key(stroke, true)) else {
            panic!("{stroke} should scroll the comparison");
        };
        assert_eq!(
            step.destination(px(-40.), px(80.), px(150.)),
            px(expected),
            "{stroke}"
        );
    }
}

#[test]
fn activating_a_window_or_double_clicking_through_the_banner_cannot_choose_a_version() {
    assert!(deliberate_click(&ClickEvent::default()));
    let mut mouse = MouseClickEvent::default();
    mouse.down.click_count = 1;
    mouse.up.click_count = 1;
    assert!(deliberate_click(&ClickEvent::Mouse(mouse.clone())));

    mouse.down.first_mouse = true;
    assert!(!deliberate_click(&ClickEvent::Mouse(mouse.clone())));
    mouse.down.first_mouse = false;
    mouse.up.click_count = 2;
    assert!(!deliberate_click(&ClickEvent::Mouse(mouse.clone())));
    mouse.up.click_count = 1;
    mouse.down.modifiers = Modifiers::control();
    assert!(!deliberate_click(&ClickEvent::Mouse(mouse.clone())));
    mouse.down.modifiers = Modifiers::none();
    mouse.up.button = MouseButton::Right;
    mouse.down.button = MouseButton::Right;
    assert!(!deliberate_click(&ClickEvent::Mouse(mouse)));

    let tap = |tap_count| {
        ClickEvent::Touch(TouchClickEvent {
            tap_count,
            ..Default::default()
        })
    };
    assert!(deliberate_click(&tap(1)));
    assert!(!deliberate_click(&tap(2)));
}
