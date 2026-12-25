use super::{DropTarget, transfer::uri_list};
use std::path::Path;

#[test]
fn the_native_offer_is_one_absolute_file_even_with_spaces_and_reserved_characters() {
    let raw = uri_list(Path::new("/tmp/isolated/ä #100%.txt")).unwrap();
    assert_eq!(raw, "file:///tmp/isolated/%C3%A4%20%23100%25.txt\r\n");
    assert!(uri_list(Path::new("relative/file")).is_none());
}

#[test]
fn the_recipient_can_reply_just_after_release_but_cannot_change() {
    let mut target = DropTarget::default();
    assert!(!target.take_matching(Some(9)));
    target.motion(9);
    assert!(!target.take_matching(Some(8)));
    assert!(!target.take_matching(Some(9)));
    target.motion(8);
    target.motion(9);
    assert!(target.take_matching(Some(9)));
    assert!(!target.take_matching(Some(9)));
    target.motion(9);
    assert!(!target.take_matching(None));
    assert!(!target.take_matching(Some(9)));
}

#[test]
fn lost_ownership_and_revoked_sources_never_grant_an_export() {
    use super::transfer::{Decision::*, decision};
    use std::time::Duration;
    let now = Duration::ZERO;
    assert_eq!(decision(true, true, false, now), Wait);
    assert_eq!(decision(true, true, true, now), Copy);
    assert_eq!(decision(true, false, true, now), Cancel);
    assert_eq!(decision(false, true, true, now), Cancel);
    assert_eq!(decision(true, true, false, Duration::from_secs(1)), Cancel);
}
