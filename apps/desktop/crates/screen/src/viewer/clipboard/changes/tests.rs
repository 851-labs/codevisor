use super::{Change, Changes};
use std::sync::Arc;

#[test]
fn an_existing_clipboard_is_never_sent_just_by_enabling_sharing() {
    let changes = Changes::new(40);
    assert!(matches!(changes.next(40, None), Change::None));
    assert!(matches!(changes.next(41, None), Change::Read));
}

#[test]
fn a_new_local_copy_wins_when_a_remote_transfer_finishes() {
    let mut changes = Changes::new(3);
    let old = Arc::new("remote".to_string());
    assert!(matches!(changes.next(4, Some(&old)), Change::Read));
    assert_eq!(
        changes.read(4, Some(&old), Some("local".into())).as_deref(),
        Some("local")
    );
    assert!(matches!(changes.next(4, Some(&old)), Change::None));
    let new = Arc::new("remote".to_string());
    assert!(matches!(changes.next(4, Some(&new)), Change::Write(_)));
}

#[test]
fn a_delayed_owner_change_does_not_echo_the_written_text() {
    let mut changes = Changes::new(7);
    let remote = Arc::new("✓".to_string());
    changes.wrote(&remote);
    assert!(matches!(changes.next(7, Some(&remote)), Change::None));
    assert!(matches!(changes.next(8, Some(&remote)), Change::Read));
    assert_eq!(changes.read(8, Some(&remote), Some("✓".into())), None);
    assert!(matches!(changes.next(8, Some(&remote)), Change::None));
    assert_eq!(
        changes.read(9, Some(&remote), Some("✓".into())).as_deref(),
        Some("✓")
    );
}

#[test]
fn a_local_copy_after_a_remote_write_is_sent_if_different() {
    let mut changes = Changes::new(17);
    changes.wrote(&Arc::new("remote".to_string()));
    assert_eq!(
        changes.read(19, None, Some("newer".into())).as_deref(),
        Some("newer")
    );
}

#[test]
fn invalid_local_text_is_skipped_without_replacing_it_with_an_older_remote_copy() {
    for text in [
        None,
        Some(String::new()),
        Some("no\0text".into()),
        Some("🚀".repeat(16385)),
    ] {
        let mut changes = Changes::new(0);
        let remote = Arc::new("old".to_string());
        assert_eq!(changes.read(1, Some(&remote), text), None);
        assert!(matches!(changes.next(1, Some(&remote)), Change::None));
    }
}
