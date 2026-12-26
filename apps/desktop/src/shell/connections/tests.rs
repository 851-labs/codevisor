use super::*;

#[test]
fn a_retired_worktree_feed_cannot_cancel_a_fresh_verification() {
    let old = Client::worktree(4321, 41, "old".into()).unwrap();
    let remote = Client::remote(old.base_url(), "fixture".into()).unwrap();
    assert_eq!(
        identity_notice(false, Some(true), &old),
        IdentityNotice::Verifying
    );
    assert_eq!(
        identity_notice(false, Some(true), &remote),
        IdentityNotice::Warning
    );
    assert_eq!(
        identity_notice(false, Some(false), &old),
        IdentityNotice::Warning
    );
    assert_eq!(identity_notice(true, None, &old), IdentityNotice::Warning);
    assert_eq!(identity_notice(false, None, &old), IdentityNotice::Picker);
}

#[test]
fn revocation_only_removes_matching_cloud_routes_and_signout_preserves_direct_servers() {
    assert!(matches_relay(Some("one"), Some("one")));
    assert!(!matches_relay(Some("one"), Some("two")));
    assert!(!matches_relay(None, Some("one")));
    assert!(matches_relay(Some("one"), None));
    assert!(!matches_relay(None, None));
}
