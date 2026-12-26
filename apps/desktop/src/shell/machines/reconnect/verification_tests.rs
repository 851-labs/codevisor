use super::*;
use desktop_core::ServerError;
use futures_util::FutureExt;
use std::{cell::Cell, io};

fn relay() -> Client {
    Client::remote("http://127.0.0.1:1", "fixture".into()).unwrap()
}

fn restore() -> Opening {
    Opening {
        device: "remote".into(),
        target: OpenTarget::Restore,
    }
}

fn machine() -> Machine {
    serde_json::from_value(serde_json::json!({
        "id": "server", "machineId": "instance", "name": "Remote", "platform": "linux", "version": "1"
    }))
    .unwrap()
}

fn http_error(code: &str) -> anyhow::Error {
    ServerError {
        status: code.parse().unwrap(),
        message: String::new(),
    }
    .into()
}

#[tokio::test]
async fn restore_rechecks_the_connected_client_until_info_recovers_with_capped_backoff() {
    let client = relay();
    let mut errors = [
        io::Error::from(io::ErrorKind::ConnectionReset).into(),
        http_error("503"),
        http_error("408"),
        http_error("429"),
        http_error("500"),
        http_error("502"),
    ]
    .into_iter();
    let mut delays = Vec::new();
    let result = verify_connected(
        &restore(),
        &client,
        || true,
        async |attempt, device| {
            assert_eq!(attempt.connection_id(), client.connection_id());
            assert_eq!(device, "remote");
            if let Some(error) = errors.next() {
                return Err(error);
            }
            Ok((attempt, machine()))
        },
        async |delay| delays.push(delay),
    )
    .await;
    let (verified, info) = result.unwrap().unwrap();
    assert_eq!(verified.connection_id(), client.connection_id());
    assert_eq!(info.id, "server");
    assert_eq!(delays, [1, 2, 4, 8, 15, 15].map(Duration::from_secs));
}

#[tokio::test]
async fn a_contextual_identity_mismatch_stops_restore_backoff_and_draft_verification() {
    let client = relay();
    for opening in [
        restore(),
        Opening {
            target: OpenTarget::Draft(relay().connection_id()),
            ..restore()
        },
    ] {
        let mut missing = machine();
        missing.machine_id = None;
        let mismatch = desktop_core::sync::verify_machine(client.clone(), &missing)
            .await
            .unwrap_err()
            .context("checking relay");
        let mut error = Some(mismatch);
        let result = verify_connected(
            &opening,
            &client,
            || true,
            async |_, _| Err(error.take().expect("retried a rejected identity")),
            async |_| panic!("identity mismatch entered backoff"),
        )
        .await;
        assert!(matches!(result, Some(Err(error)) if is_identity_mismatch(&error)));
    }
}

#[tokio::test]
async fn identity_failures_and_denied_access_end_even_an_active_retry() {
    let malformed = serde_json::from_str::<Machine>("{}").unwrap_err();
    for error in [
        anyhow::anyhow!("The destination device changed."),
        anyhow::anyhow!("Server did not supply an identity.").context("checking identity"),
        anyhow::Error::from(malformed).context("unexpected response"),
        http_error("401"),
        http_error("403"),
        http_error("404"),
    ] {
        let mut errors = [http_error("503"), error].into_iter();
        let mut waits = 0;
        let result = verify_connected(
            &restore(),
            &relay(),
            || true,
            async |_, _| Err(errors.next().expect("retried a terminal failure")),
            async |_| waits += 1,
        )
        .await;
        assert!(matches!(result, Some(Err(_))));
        assert_eq!(waits, 1);
    }
}

#[test]
fn rejection_cancels_only_the_failed_devices_automatic_work() {
    let mut reconnect = Reconnect::default();
    for device in ["retrying", "independent"] {
        reconnect.retries.insert(
            device.into(),
            Retry {
                failures: 2,
                waiting: Some(Task::ready(())),
            },
        );
    }
    reconnect.dialing.insert("dialing".into());
    reconnect.verifying.insert(
        "verifying".into(),
        Verification {
            source: Some(relay().connection_id()),
            connection: relay().connection_id(),
            _task: Task::ready(()),
        },
    );
    assert!(reconnect.explicit_pending());
    for device in ["retrying", "dialing", "verifying"] {
        assert!(!reconnect.available(device));
        reconnect.reject_identity(device);
        assert!(!reconnect.available(device));
        assert!(!reconnect.dialing.contains(device));
        assert!(!reconnect.verifying.contains_key(device));
        assert!(!reconnect.retries.contains_key(device));
        assert!(!reconnect.take(device));
        assert!(reconnect.available(device));
    }
    assert!(!reconnect.explicit_pending());
    assert!(reconnect.retries["independent"].waiting.is_some());
}

#[test]
fn a_late_verification_cannot_cancel_the_replacement_check() {
    let mut reconnect = Reconnect::default();
    let old = relay().connection_id();
    let current = relay().connection_id();
    reconnect.verifying.insert(
        "remote".into(),
        Verification {
            source: Some(relay().connection_id()),
            connection: current,
            _task: Task::ready(()),
        },
    );
    assert!(!reconnect.finish_check("remote", old));
    assert!(reconnect.explicit_pending());
    assert!(reconnect.finish_check("remote", current));
    assert!(reconnect.available("remote"));
}

#[test]
fn cancelling_a_restore_drops_the_pending_timer() {
    let (wake, timer) = tokio::sync::oneshot::channel::<()>();
    let mut timer = Some(timer);
    let result = verify_connected(
        &restore(),
        &relay(),
        || true,
        async |_, _| Err(http_error("503")),
        async |_| timer.take().unwrap().await.unwrap(),
    )
    .now_or_never();
    assert!(result.is_none());
    assert!(wake.is_closed());
}

#[tokio::test]
async fn a_replacement_on_the_same_origin_cancels_backoff_and_discards_late_success() {
    let original = relay();
    let replacement = relay();
    let owner = Cell::new(original.connection_id());
    let current = || owner.get() == original.connection_id();
    let mut attempts = 0;
    let result = verify_connected(
        &restore(),
        &original,
        current,
        async |_, _| {
            attempts += 1;
            assert_eq!(attempts, 1, "retried a replaced connection");
            Err(http_error("503"))
        },
        async |_| owner.set(replacement.connection_id()),
    )
    .await;
    assert!(result.is_none());
    assert_eq!(owner.get(), replacement.connection_id());

    owner.set(original.connection_id());
    let result = verify_connected(
        &restore(),
        &original,
        current,
        async |client, _| {
            owner.set(replacement.connection_id());
            Ok((client, machine()))
        },
        async |_| panic!("lost ownership"),
    )
    .await;
    assert!(result.is_none());
    assert_eq!(owner.get(), replacement.connection_id());
}

#[tokio::test]
async fn draft_failures_are_returned_without_holding_up_explicit_navigation() {
    let opening = Opening {
        target: OpenTarget::Draft(relay().connection_id()),
        ..restore()
    };
    let result = verify_connected(
        &opening,
        &relay(),
        || true,
        async |_, _| Err(http_error("503")),
        async |_| panic!("draft was retried"),
    )
    .await;
    assert!(matches!(result, Some(Err(_))));
}
