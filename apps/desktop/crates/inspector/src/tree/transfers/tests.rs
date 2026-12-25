use super::{Transfers, label};

#[test]
fn every_callback_finishes_only_its_own_batch() {
    for newest_first in [false, true] {
        let mut transfers = Transfers::default();
        let a = transfers.start("Uploading Alpha".into());
        let b = transfers.start("Uploading Beta".into());
        assert!(transfers.running());
        assert_eq!(transfers.status().unwrap(), "2 transfers in progress");
        let (first, last, remaining) = if newest_first {
            (b, a, "Uploading Alpha")
        } else {
            (a, b, "Uploading Beta")
        };
        transfers.finish(first, None);
        assert_eq!(transfers.status().unwrap(), remaining);
        transfers.finish(first, Some("late failure".into()));
        assert!(transfers.error.is_none());
        transfers.finish(last, None);
        assert!(!transfers.running());
        assert!(transfers.status().is_none());
    }
}

#[test]
fn a_failure_survives_other_completions_and_concurrent_starts() {
    let mut transfers = Transfers::default();
    let a = transfers.start("Uploading Image".into());
    let b = transfers.start("Downloading Image".into());
    transfers.finish(b, Some("Disk full".into()));
    let c = transfers.start("Copying Image".into());
    transfers.finish(a, None);
    transfers.finish(c, None);
    assert_eq!(transfers.error.as_deref(), Some("Disk full"));
    let d = transfers.start("Downloading Image".into());
    assert!(transfers.error.is_none());
    transfers.finish(d, Some("Offline".into()));
    assert_eq!(transfers.error.as_deref(), Some("Offline"));
}

#[test]
fn transfer_text_uses_the_selected_name_or_the_count() {
    assert_eq!(label("Uploading", "March.txt", 1), "Uploading March.txt…");
    assert_eq!(label("Copying", "March.txt", 2), "Copying 2 items…");
    assert_eq!(
        label("Downloading", "field\nnotes", 1),
        "Downloading field notes…"
    );
}

#[tokio::test]
async fn waiting_transfers_are_limited_and_retired_with_the_tree() {
    let transfers = Transfers::default();
    let permits = transfers.permits();
    let first = permits.try_acquire().unwrap();
    let _second = permits.try_acquire().unwrap();
    assert!(permits.try_acquire().is_err());
    drop(first);
    let permit = permits.try_acquire().unwrap();
    drop(transfers);
    drop(permit);
    assert!(permits.acquire().await.is_err());
}

#[test]
fn menu_to_picker_handoff_flushes_one_pending_refresh_after_selection_validation() {
    let mut transfers = Transfers::default();
    let upload = transfers.start("Uploading Bundle".into());
    let menu = transfers.hold_selection();
    transfers.finish(upload, None);
    assert!(!transfers.refresh_after_upload());
    let picker = transfers.hold_selection();
    assert!(!transfers.release_selection(menu));
    assert!(!transfers.refresh_after_upload());
    assert!(!transfers.release_selection(menu));
    assert!(transfers.selecting());
    assert!(transfers.release_selection(picker));
    assert!(!transfers.selecting());
    let another = transfers.hold_selection();
    assert!(!transfers.release_selection(another));
    assert!(transfers.refresh_after_upload());
}
