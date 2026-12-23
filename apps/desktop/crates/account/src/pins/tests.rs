use super::*;
use crate::test_support::{machine, roster};
use serde_json::{Value, json};
use tempfile::TempDir;

fn store(dir: &TempDir, cloud: &str, user: &str) -> Store {
    Store::new(dir.path().to_owned(), &Origin::parse(cloud).unwrap(), user)
}

#[tokio::test]
async fn clearing_machine_pins_is_repeatable_and_only_affects_the_selected_profile() {
    let first = tempfile::tempdir().unwrap();
    let second = tempfile::tempdir().unwrap();
    let machines = roster(json!([machine("box", 1)]));
    for dir in [&first, &second] {
        store(dir, "https://cloud.test", "alice")
            .reconcile(&machines, None)
            .await
            .unwrap();
    }
    let kept = first.path().join("profile.json");
    fs::write(&kept, b"{}").unwrap();
    for _ in 0..2 {
        crate::clear_machine_trust(first.path()).unwrap();
    }
    assert!(!first.path().join("machine-pins.json").exists());
    assert!(second.path().join("machine-pins.json").exists());
    assert!(kept.exists());
}

#[tokio::test]
async fn first_trust_is_durable_and_specific_to_origin_user_and_exact_device() {
    let dir = tempfile::tempdir().unwrap();
    let account = store(&dir, "https://Cloud.example:443", "alice");
    let laptop = machine("Device", 1);
    let studio = machine("device", 2);
    let initial = roster(json!([laptop, studio]));
    let first = account.clone().reconcile(&initial, None).await.unwrap();
    assert!(
        matches!(first.trust(initial.get("Device").unwrap()),Trust::Verified(key) if key == laptop["publicKey"])
    );
    drop(first);
    let file = fs::read(dir.path().join("machine-pins.json")).unwrap();
    let stored: Value = serde_json::from_slice(&file).unwrap();
    assert_eq!(
        stored,
        json!({"origins":{"https://cloud.example":{"alice":{
            "Device":laptop["publicKey"],"device":studio["publicKey"]
        }}}})
    );
    let swapped = roster(json!([machine("Device", 2)]));
    let device = swapped.get("Device").unwrap();
    for other in [
        store(&dir, "https://cloud.example", "bob"),
        store(&dir, "https://other.example", "alice"),
    ] {
        let pins = other.reconcile(&swapped, None).await.unwrap();
        assert!(matches!(pins.trust(device), Trust::Verified(_)));
    }
    account
        .clone()
        .reconcile(&Roster::default(), None)
        .await
        .unwrap();
    let reopened = account.reconcile(&swapped, None).await.unwrap();
    assert!(matches!(reopened.trust(device),Trust::Changed(pin) if pin == laptop["publicKey"]));
}

#[tokio::test]
async fn confirmation_is_bound_to_both_the_reviewed_and_previously_saved_key() {
    let dir = tempfile::tempdir().unwrap();
    let account = store(&dir, "https://cloud.example", "user");
    let saved = roster(json!([machine("A", 1)]));
    let changed = roster(json!([machine("A", 2)]));
    let later = roster(json!([machine("A", 3)]));
    let first = account.clone().reconcile(&saved, None).await.unwrap();
    let second = account
        .clone()
        .reconcile(&changed, Some(first))
        .await
        .unwrap();
    let review = second.review(changed.get("A").unwrap()).unwrap();
    let third = account
        .clone()
        .reconcile(&later, Some(second.clone()))
        .await
        .unwrap();
    assert!(matches!(third.confirm(review.clone()).await, Err(CHANGED)));
    let current = third.review(later.get("A").unwrap()).unwrap();
    let trusted = third.confirm(current).await.unwrap();
    assert!(matches!(
        trusted.trust(later.get("A").unwrap()),
        Trust::Verified(_)
    ));
    assert!(matches!(second.confirm(review).await, Err(CHANGED)));
    let refreshed = account
        .clone()
        .reconcile(&changed, Some(second))
        .await
        .unwrap();
    let review = refreshed.review(changed.get("A").unwrap()).unwrap();
    assert_eq!(review.previous, machine("A", 3)["publicKey"]);
    let restored = account.reconcile(&later, None).await.unwrap();
    assert!(matches!(
        restored.trust(later.get("A").unwrap()),
        Trust::Verified(_)
    ));
}

#[tokio::test]
async fn losing_the_file_during_a_session_does_not_make_a_replacement_key_first_trust() {
    let dir = tempfile::tempdir().unwrap();
    let account = store(&dir, "https://cloud.example", "user");
    let known = roster(json!([machine("A", 1)]));
    let saved = account.clone().reconcile(&known, None).await.unwrap();
    fs::remove_file(dir.path().join("machine-pins.json")).unwrap();
    let replacement = roster(json!([machine("A", 2)]));
    let current = account
        .clone()
        .reconcile(&replacement, Some(saved))
        .await
        .unwrap();
    let machine_a = replacement.get("A").unwrap();
    assert_eq!(
        current.review(machine_a).unwrap().previous,
        machine("A", 1)["publicKey"]
    );
    let reopened = account.reconcile(&replacement, None).await.unwrap();
    assert!(matches!(reopened.trust(machine_a), Trust::Changed(_)));
}

#[tokio::test]
async fn a_damaged_pin_file_never_becomes_first_trust_or_an_implicit_replacement() {
    let dir = tempfile::tempdir().unwrap();
    let account = store(&dir, "https://cloud.example", "user");
    let saved = roster(json!([machine("A", 1)]));
    let changed = roster(json!([machine("A", 2)]));
    let device = changed.get("A").unwrap();
    let pins = account.clone().reconcile(&saved, None).await.unwrap();
    let pins = account
        .clone()
        .reconcile(&changed, Some(pins))
        .await
        .unwrap();
    let review = pins.review(device).unwrap();
    let path = dir.path().join("machine-pins.json");
    fs::write(&path, b"{").unwrap();
    assert!(matches!(pins.confirm(review).await, Err(UNAVAILABLE)));
    assert!(matches!(pins.trust(device), Trust::Changed(_)));
    assert!(matches!(
        account.reconcile(&changed, None).await,
        Err(UNAVAILABLE)
    ));
    assert_eq!(fs::read(&path).unwrap(), b"{");
}

#[tokio::test]
async fn invalid_or_unregistered_keys_are_never_pinned_or_offered_for_review() {
    let dir = tempfile::tempdir().unwrap();
    let account = store(&dir, "https://cloud.example", "user");
    let mut malformed = machine("A", 1);
    malformed["publicKey"] = json!("YWJj");
    let list = roster(json!([malformed]));
    let pins = account.clone().reconcile(&list, None).await.unwrap();
    assert!(matches!(pins.trust(list.get("A").unwrap()), Trust::Invalid));
    let authoritative = roster(json!([machine("A", 1)]));
    let device = authoritative.get("A").unwrap();
    assert!(matches!(pins.trust(device), Trust::Checking));
    let updated = account.reconcile(&authoritative, Some(pins)).await.unwrap();
    assert!(matches!(updated.trust(device), Trust::Verified(_)));
}
