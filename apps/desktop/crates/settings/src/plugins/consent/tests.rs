use super::*;
use outbox::{Outcome, Session};
use reqwest::StatusCode;
use std::{cell::RefCell, fs, future::ready};

#[tokio::test]
async fn discarded_or_stale_prompts_cannot_write_consent_for_another_connection_or_account()
-> Result<()> {
    let directory = tempfile::tempdir()?;
    let mut profile = Profile::new(directory.path());
    let machine = Client::new("https://machine.example.test", None)?;
    let reconnect = Client::new(machine.base_url(), None)?;
    let grant = Grant::Custom(Receipt::http("Notes", "mcp.example.test"));
    drop(profile.approval(&machine, grant.clone()));
    assert_eq!(fs::read_dir(directory.path())?.count(), 0);

    let original = profile.approval(&machine, grant.clone());
    assert!(matches!(
        original.record(&reconnect).await?,
        Recorded::Unavailable
    ));
    let cloud = CloudSession::new("https://cloud.example.test", "fixture")?;
    let delivery = Arc::new(Delivery::new(&cloud)?);
    profile.replace(profile.current.outbox.clone(), Some(delivery));
    let signed_in = profile.approval(&machine, grant.clone());
    profile.sync(None);
    for stale in [original, signed_in] {
        assert!(matches!(
            stale.record(&machine).await?,
            Recorded::Unavailable
        ));
    }
    assert_eq!(fs::read_dir(directory.path())?.count(), 0);

    let confirmed = profile.approval(&machine, grant);
    assert!(matches!(confirmed.record(&machine).await?, Recorded::Saved));
    let pending = fs::read(directory.path().join("plugin-consent-outbox.json"))?;
    let body: Value = serde_json::from_slice(&pending)?;
    assert_eq!(
        body["pending"][0]["receipt"]["pluginId"],
        "custom:mcp.example.test"
    );
    Ok(())
}

#[test]
fn command_receipts_distinguish_exact_arguments_without_sharing_paths_or_values() {
    let receipt = |args: &[&str]| {
        Receipt::command(
            "Notes",
            r"C:\private\Runner.EXE",
            &args.iter().map(|s| s.to_string()).collect::<Vec<_>>(),
        )
        .unwrap()
    };
    let first = receipt(&["sensitive value"]);
    let second = receipt(&["sensitive", "value"]);
    assert_ne!(first.consent_key, second.consent_key);
    assert!(first.plugin_id.starts_with("custom:stdio:"));
    assert!(!first.plugin_id.contains(char::is_whitespace));
    let wire = serde_json::to_value(first).unwrap();
    assert_eq!(
        wire["metadata"],
        json!({"name":"Notes","publisher":"runner.exe","version":"custom"})
    );
    let text = wire.to_string();
    assert!(!text.contains("private") && !text.contains("sensitive"));
}

#[tokio::test]
async fn signed_out_consent_survives_relaunch_and_stays_with_the_first_account_after_failure()
-> Result<()> {
    let profile = tempfile::tempdir()?;
    let open = || Outbox::new(profile.path());
    let pending = Receipt::http("Notes", "mcp.example.test");
    open().record(Owner::SignedOut, pending).await?;
    let stale = Session::new("previous-session");
    stale.close();
    open()
        .flush(stale, "previous-account".into(), |_| async {
            panic!("A retry queued before sign-out must not claim new records")
        })
        .await?;
    let first = RefCell::new(Vec::new());
    open()
        .flush(Session::new("session-a"), "account-a".into(), |receipt| {
            first.borrow_mut().push(receipt.plugin_id);
            ready(Outcome::Retry)
        })
        .await?;
    assert_eq!(*first.borrow(), ["custom:mcp.example.test"]);

    open()
        .flush(Session::new("session-b"), "account-b".into(), |_| async {
            panic!("A different account must not receive this consent")
        })
        .await?;
    let delivered = RefCell::new(Vec::new());
    open()
        .flush(Session::new("renewed"), "account-a".into(), |receipt| {
            delivered.borrow_mut().push(receipt.plugin_id);
            ready(Outcome::Delivered)
        })
        .await?;
    assert_eq!(*delivered.borrow(), ["custom:mcp.example.test"]);
    assert_eq!(fs::read_dir(profile.path())?.count(), 0);
    Ok(())
}

#[tokio::test]
async fn authorization_or_route_failures_pause_the_batch_until_a_later_retry() -> Result<()> {
    let profile = tempfile::tempdir()?;
    let outbox = Outbox::new(profile.path());
    for host in ["one", "two"] {
        outbox
            .record(
                Owner::Account("owner".into()),
                Receipt::http("Example", host),
            )
            .await?;
    }
    for status in [
        StatusCode::UNAUTHORIZED,
        StatusCode::NOT_FOUND,
        StatusCode::TOO_MANY_REQUESTS,
    ] {
        let attempted = RefCell::new(Vec::new());
        outbox
            .flush(Session::new("old"), "owner".into(), |receipt| {
                attempted.borrow_mut().push(receipt.plugin_id);
                ready(cloud::outcome(status, false))
            })
            .await?;
        assert_eq!(*attempted.borrow(), ["custom:one"]);
    }
    let attempted = RefCell::new(Vec::new());
    outbox
        .flush(Session::new("new"), "owner".into(), |receipt| {
            attempted.borrow_mut().push(receipt.plugin_id);
            ready(Outcome::Delivered)
        })
        .await?;
    assert_eq!(*attempted.borrow(), ["custom:one", "custom:two"]);
    Ok(())
}

#[tokio::test]
async fn deferred_delivery_scopes_unverified_sessions_and_settles_only_final_responses()
-> Result<()> {
    let profile = tempfile::tempdir()?;
    let outbox = Outbox::new(profile.path());
    let client = CloudSession::new("https://cloud.example.test", "fictional-session")?;
    let delivery = Delivery::new(&client)?;
    let owner = delivery.owner();
    let Owner::Session(key) = owner.clone() else {
        panic!()
    };
    for host in ["rejected", "later", "unconfirmed", "accepted"] {
        outbox
            .record(owner.clone(), Receipt::http("Example", host))
            .await?;
    }
    let file = fs::read_to_string(profile.path().join("plugin-consent-outbox.json"))?;
    assert!(!file.contains("fictional-session"));
    for (origin, token) in [
        ("https://cloud.example.test", "another-session"),
        ("https://other.example.test", "fictional-session"),
    ] {
        let other = CloudSession::new(origin, token)?;
        assert!(!delivery.matches(&other));
        let other = Delivery::new(&other)?;
        outbox
            .flush(other.session, "other-account".into(), |_| async {
                panic!("Only the session that recorded consent may claim it")
            })
            .await?;
    }
    outbox
        .flush(Session::new(key), "account".into(), |receipt| {
            let (status, acknowledged) = match receipt.plugin_id.as_str() {
                "custom:rejected" => (StatusCode::BAD_REQUEST, false),
                "custom:later" => (StatusCode::SERVICE_UNAVAILABLE, false),
                "custom:unconfirmed" => (StatusCode::OK, false),
                "custom:accepted" => (StatusCode::OK, true),
                _ => panic!(),
            };
            ready(cloud::outcome(status, acknowledged))
        })
        .await?;

    let remaining = RefCell::new(Vec::new());
    Outbox::new(profile.path())
        .flush(Session::new("new-session"), "account".into(), |receipt| {
            remaining.borrow_mut().push(receipt.plugin_id);
            ready(Outcome::Delivered)
        })
        .await?;
    assert_eq!(*remaining.borrow(), ["custom:later", "custom:unconfirmed"]);
    Ok(())
}

#[tokio::test]
async fn an_in_flight_acknowledgment_cannot_remove_a_newer_confirmation() -> Result<()> {
    let profile = tempfile::tempdir()?;
    let outbox = Outbox::new(profile.path());
    let owner = Owner::Account("owner".into());
    let record = |name| outbox.record(owner.clone(), Receipt::http(name, "example.test"));
    record("Original").await?;
    record("Reviewed").await?;
    let sent = RefCell::new(Vec::new());
    outbox
        .flush(Session::new("session"), "owner".into(), |receipt| {
            sent.borrow_mut()
                .push(serde_json::to_value(receipt).unwrap()["metadata"]["name"].clone());
            async {
                record("Newer").await.unwrap();
                Outcome::Delivered
            }
        })
        .await?;
    assert_eq!(*sent.borrow(), [json!("Reviewed")]);
    outbox
        .flush(Session::new("session"), "owner".into(), |receipt| {
            sent.borrow_mut()
                .push(serde_json::to_value(receipt).unwrap()["metadata"]["name"].clone());
            ready(Outcome::Delivered)
        })
        .await?;
    assert_eq!(*sent.borrow(), [json!("Reviewed"), json!("Newer")]);
    Ok(())
}

#[tokio::test]
async fn reset_only_clears_the_current_profiles_outbox_and_rejects_late_writes() -> Result<()> {
    let first = tempfile::tempdir()?;
    let second = tempfile::tempdir()?;
    fs::write(first.path().join("keep"), b"unrelated")?;
    let mut outbox = Outbox::new(first.path());
    let other = Outbox::new(second.path());
    let approval = Receipt::http("Tool", "example.test");
    outbox.record(Owner::SignedOut, approval.clone()).await?;
    other.record(Owner::SignedOut, approval.clone()).await?;
    let stale = outbox.clone();
    let clear = outbox.reset();
    assert!(
        outbox
            .record(Owner::SignedOut, approval.clone())
            .await
            .is_err()
    );
    clear.await?;
    assert!(
        stale
            .record(Owner::SignedOut, approval.clone())
            .await
            .is_err()
    );
    assert_eq!(fs::read(first.path().join("keep"))?, b"unrelated");
    assert_eq!(fs::read_dir(first.path())?.count(), 1);
    outbox.record(Owner::SignedOut, approval).await?;
    let sent = RefCell::new(Vec::new());
    other
        .flush(Session::new("session"), "account".into(), |receipt| {
            sent.borrow_mut().push(receipt.plugin_id);
            ready(Outcome::Delivered)
        })
        .await?;
    assert_eq!(*sent.borrow(), ["custom:example.test"]);
    Ok(())
}

#[tokio::test]
async fn unreadable_outbox_blocks_installation_without_overwriting_pending_records() -> Result<()> {
    let directory = tempfile::tempdir()?;
    let profile = Profile::new(directory.path());
    let client = Client::new("https://machine.example.test", None)?;
    let grant = Grant::Custom(Receipt::http("Tool", "mcp.example.test"));
    assert_eq!(fs::read_dir(directory.path())?.count(), 0);

    let path = directory.path().join("plugin-consent-outbox.json");
    let damaged = br#"{"pending":["#;
    fs::write(&path, damaged)?;
    let outcome = profile.approval(&client, grant).record(&client).await?;
    assert!(matches!(outcome, Recorded::Unavailable));
    assert_eq!(fs::read(path)?, damaged);
    Ok(())
}

#[cfg(unix)]
#[tokio::test]
async fn an_outbox_symlink_cannot_redirect_receipts_into_another_profile() -> Result<()> {
    let profile = tempfile::tempdir()?;
    let other = tempfile::tempdir()?;
    let target = other.path().join("plugin-consent-outbox.json");
    fs::write(&target, br#"{"pending":[]}"#)?;
    let link = profile.path().join("plugin-consent-outbox.json");
    std::os::unix::fs::symlink(&target, &link)?;
    let outbox = Outbox::new(profile.path());
    let receipt = Receipt::http("Test", "example.test");
    assert!(outbox.record(Owner::SignedOut, receipt).await.is_err());
    assert!(link.is_symlink());
    assert_eq!(fs::read(&target)?, br#"{"pending":[]}"#);
    Ok(())
}
