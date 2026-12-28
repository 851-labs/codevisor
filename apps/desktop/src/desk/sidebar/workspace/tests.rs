use super::{Button, Lifecycle, Reveal, Slot, Trailing, pin_menu_item};
use gpui::{Overflow, Position, div, prelude::*, px};
use gpui_kit_assets::IconName;

fn labels(lifecycle: Lifecycle) -> Vec<&'static str> {
    lifecycle
        .buttons()
        .map(|button| button.appearance().1)
        .collect()
}

#[test]
fn pinning_preserves_the_control_while_changing_its_label() {
    let active = |pin| Lifecycle::Active {
        pin,
        rename: true,
        archive: true,
    };
    assert_eq!(labels(active(Some(false))), ["Pin", "Rename", "Archive"]);
    assert_eq!(labels(active(Some(true))), ["Unpin", "Rename", "Archive"]);
    assert_eq!(labels(active(None)), ["Rename", "Archive"]);
    assert_eq!(Button::Pin(false).appearance().0, Slot::Pin);
    assert_eq!(Button::Pin(true).appearance().0, Slot::Pin);
    assert_eq!(pin_menu_item(false), ("Pin", IconName::Pin));
    assert_eq!(pin_menu_item(true), ("Unpin", IconName::PinOff));
}

#[test]
fn pointer_hover_removes_only_rename_from_the_layout_including_its_gap() {
    let mut clip = Button::Rename.clip(Reveal::Pointer).unwrap();
    let style = clip.style();
    assert_eq!(style.position, Some(Position::Absolute));
    assert_eq!(style.size.width, Some(px(0.).into()));
    assert_eq!(style.overflow.x, Some(Overflow::Hidden));

    for button in [
        Button::Pin(false),
        Button::Pin(true),
        Button::Archive,
        Button::Restore,
    ] {
        assert!(button.clip(Reveal::Pointer).is_none(), "{button:?}");
        assert!(button.clip(Reveal::Keyboard).is_none(), "{button:?}");
    }
    assert!(Button::Rename.clip(Reveal::Keyboard).is_none());
}

#[test]
fn hover_and_keyboard_focus_keep_the_same_action_slots_in_order() {
    let active = Lifecycle::Active {
        pin: Some(true),
        rename: true,
        archive: true,
    };
    for requested in [Reveal::Idle, Reveal::Pointer, Reveal::Keyboard] {
        let mut slots = Vec::new();
        let mut trailing = Trailing::default();
        let reveal = active.add_actions(&mut trailing, requested, |button| {
            let (slot, label, _, _) = button.appearance();
            slots.push(slot);
            div().id(label)
        });
        assert_eq!(slots, [Slot::Pin, Slot::Rename, Slot::Archive]);
        assert_eq!(reveal, requested);
    }
}

#[test]
fn a_rename_only_row_keeps_its_details_on_hover_and_its_link_in_both_modes() {
    let active = Lifecycle::Active {
        pin: None,
        rename: true,
        archive: false,
    };
    for (requested, show_details) in [(Reveal::Pointer, true), (Reveal::Keyboard, false)] {
        let mut trailing = Trailing::default();
        trailing.link(div().id("pr"));
        trailing.property(div());
        let reveal = active.add_actions(&mut trailing, requested, |button| {
            div().id(button.appearance().1)
        });
        let in_flow = trailing
            .layout(reveal, false)
            .map(|mut group| group.style().position != Some(Position::Absolute))
            .collect::<Vec<_>>();
        assert_eq!(
            in_flow,
            [true, show_details, !show_details],
            "{requested:?}"
        );
    }
}

#[test]
fn a_read_only_archive_has_no_mutating_controls() {
    assert!(labels(Lifecycle::Fixed).is_empty());
    assert!(labels(Lifecycle::Archived { restore: false }).is_empty());
    assert_eq!(labels(Lifecycle::Archived { restore: true }), ["Restore"]);
    assert_ne!(
        Button::Restore.appearance().0,
        Button::Archive.appearance().0
    );
}

#[test]
fn a_fixed_runner_or_an_archive_in_progress_keeps_only_valid_actions() {
    let pin = Some(false);
    assert_eq!(
        labels(Lifecycle::Active {
            pin,
            rename: false,
            archive: false
        }),
        ["Pin"]
    );
    assert_eq!(
        labels(Lifecycle::Active {
            pin,
            rename: true,
            archive: false
        }),
        ["Pin", "Rename"]
    );
    assert_eq!(
        labels(Lifecycle::Active {
            pin,
            rename: false,
            archive: true
        }),
        ["Pin", "Archive"]
    );
}

#[test]
fn the_spoken_value_exposes_selection_and_archive_even_before_old_pins_are_removed() {
    use super::row_value;
    assert_eq!(row_value(true, false, true), Some("Selected, Pinned"));
    assert_eq!(row_value(false, false, true), Some("Pinned"));
    assert_eq!(row_value(true, false, false), Some("Selected"));
    assert_eq!(row_value(false, false, false), None);
    for pinned in [true, false] {
        assert_eq!(row_value(true, true, pinned), Some("Selected, Archived"));
        assert_eq!(row_value(false, true, pinned), Some("Archived"));
    }
}

#[test]
fn only_metadata_shrinks_when_the_workspace_has_a_status() {
    let ink = gpui::rgb(0x7f7f7f);
    let mut status = super::status_label("Needs Approval".into(), ink.into());
    let mut details = super::detail_label(" · Folder · feature/long-branch-name".into());
    assert_eq!(status.style().flex_shrink, Some(0.));
    assert_eq!(details.style().overflow.x, Some(Overflow::Hidden));
    assert_ne!(details.style().flex_shrink, Some(0.));
}

#[test]
fn untruncated_status_survives_missing_or_identically_named_metadata() {
    use super::{Status, Subtitle};
    let working = || Some(("Working".into(), Status::Working(None)));
    let line = Subtitle::new("Working · 菜園".into(), working());
    assert_eq!(line.status, working());
    assert_eq!(line.text, " · Working · 菜園");
    let status_only = Subtitle::new(String::new(), working());
    assert!(status_only.text.is_empty() && status_only.has_content());
    let hidden = Subtitle::new("Working".into(), None);
    assert_eq!(hidden.text, "Working");
    assert!(hidden.status.is_none());
    assert!(!Subtitle::new(String::new(), None).has_content());
}
