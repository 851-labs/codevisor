use super::*;

#[test]
fn relay_urls_and_plaintext_remote_tokens_never_enter_saved_connections() {
    let bridge = Client::remote("http://127.0.0.1:10001", "temporary".into()).unwrap();
    let plain = Client::new("http://server.test:80", None).unwrap();
    let direct = Client::new("https://server.test", None).unwrap();
    let local = Client::new("http://127.0.0.1:10002", None).unwrap();
    for token in [true, false] {
        assert!(!can_remember(&bridge, token));
        assert!(can_remember(&local, token));
        assert!(can_remember(&direct, token));
    }
    assert!(!can_remember(&plain, true));
    assert!(can_remember(&plain, false));
}

#[test]
fn loopback_development_cloud_sessions_do_not_use_the_system_keychain() {
    assert!(!persistent_cloud("http://localhost:3876"));
    assert!(!persistent_cloud("http://127.0.0.1:3876"));
    assert!(persistent_cloud("https://example.test"));
    assert!(!persistent_cloud("https://localhost:4000"));
    assert!(!persistent_cloud("https://attacker.test/api"));
    assert_eq!(
        desktop_account::canonical_origin(" HTTPS://EXAMPLE.test:443/ ").as_deref(),
        Some("https://example.test")
    );
}

#[test]
fn resuming_the_same_origin_still_requires_the_expected_machine() {
    let mut expected = SavedServer {
        preview_id: None,
        name: "A".into(),
        machine_id: "known".into(),
        instance_id: None,
        needs_token: true,
    };
    assert!(verify_server("known", Some("original"), &expected).is_ok());
    assert!(verify_server("known", None, &expected).is_err());
    assert!(verify_server("replacement", Some("original"), &expected).is_err());
    expected.instance_id = Some("original".into());
    assert!(verify_server("known", Some("original"), &expected).is_ok());
    assert!(verify_server("known", Some("replacement"), &expected).is_err());
}

#[test]
fn only_rejected_saved_connections_revoke_their_previews() {
    let origin = "https://example.test";
    let saved = SavedServer {
        preview_id: None,
        name: "Here".into(),
        machine_id: "machine".into(),
        instance_id: Some("stable".into()),
        needs_token: true,
    };
    let mismatch = verify_server("machine", Some("other"), &saved).unwrap_err();
    let persistence = Persistence::Resume(origin.into(), saved);
    for error in [
        mismatch,
        anyhow::Error::from(LostAccess("missing token")),
        desktop_core::ServerError {
            status: 401u16.try_into().unwrap(),
            message: String::new(),
        }
        .into(),
    ] {
        assert_eq!(persistence.rejected_origin(&error), Some(origin));
        assert!(Persistence::Temporary.rejected_origin(&error).is_none());
    }
    let busy = desktop_core::ServerError {
        status: 503u16.try_into().unwrap(),
        message: String::new(),
    };
    assert!(persistence.rejected_origin(&busy.into()).is_none());
    assert!(
        persistence
            .rejected_origin(&anyhow::anyhow!("network unavailable"))
            .is_none()
    );
}
