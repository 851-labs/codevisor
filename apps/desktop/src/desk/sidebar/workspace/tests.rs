use super::{Button, Lifecycle};
use crate::desk::sidebar::keyboard::Slot;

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
