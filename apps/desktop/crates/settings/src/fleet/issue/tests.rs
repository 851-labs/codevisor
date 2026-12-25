use super::*;

#[test]
fn healthy_and_transitional_items_do_not_offer_retry() {
    for state in [
        "ready",
        "disabled",
        "notInstalled",
        "installing",
        "connecting",
        "idle",
        "unknown",
    ] {
        let row = json!({"state":state,"reason":"Other message"});
        for service in [Service::Harness, Service::Plugin] {
            assert!(service.reason(&row).is_none());
        }
    }
    let required = json!({"state":"signInRequired"});
    assert!(
        Service::Harness
            .reason(&required)
            .unwrap()
            .contains("Sign in")
    );
    assert!(Service::Plugin.reason(&required).is_none());
}

fn readiness(entries: Value) -> Readiness {
    serde_json::from_value(json!({"entries": entries})).unwrap()
}

#[test]
fn a_retry_is_scoped_to_the_exact_report_on_the_reviewed_machine() {
    let row = json!({"id":"cli","state":"blocked","reason":"Missing binary"});
    let entry = json!({"key":"Mac","value":{"harnesses":[row]}});
    let report = readiness(json!([entry]));
    assert_eq!(Service::Harness.current(&report, "Mac", "cli"), Some(&row));
    assert!(Service::Plugin.current(&report, "Mac", "cli").is_none());
    assert!(Service::Harness.current(&report, "mac", "cli").is_none());
    assert!(Service::Harness.current(&report, "Mac", "other").is_none());
    for changes in [
        json!([]),
        json!([{"key":"Mac","deleted":true,"value":entry["value"]}]),
        json!([entry, entry]),
        json!([entry, {"key":"mac","value":entry["value"]}]),
        json!([{"key":"Mac","value":{"harnesses":[row,row]}}]),
        json!([{"key":"Mac","value":{"harnesses":[{"id":"cli","state":"ready"}]}}]),
        json!([{"key":"Mac","value":{"harnesses":[{"id":"cli","state":"blocked","reason":"New issue"}]}}]),
    ] {
        assert_ne!(
            Service::Harness.current(&readiness(changes), "Mac", "cli"),
            Some(&row)
        );
    }
}

#[test]
fn retries_review_all_pending_changes_for_only_one_service() {
    let reports =
        readiness(json!([{"key":"host","value":{"servers":[{"name":"Tool","state":"blocked"}]}}]));
    assert!(Service::Plugin.current(&reports, "host", "Tool").is_some());
    assert_eq!(Service::Harness.endpoint(), "/v1/sync/harnesses/reconcile");
    assert!(Service::Harness.scope().contains("uninstall"));
    assert_eq!(Service::Plugin.endpoint(), "/v1/sync/mcps/reconcile");
    assert!(Service::Plugin.scope().contains("remove plugins"));
    assert!(serde_json::from_value::<Receipt>(json!({"ok":true})).is_err());
    let receipt: Receipt = serde_json::from_value(json!({
        "applied":[], "published":[], "removed":[], "blocked":[{"id":"cli","reason":"Not found"}]
    }))
    .unwrap();
    assert_eq!(receipt.blocked[0].id, "cli");
}

#[test]
fn review_and_copy_share_one_bounded_redacted_message() {
    let reason = |text: &str| {
        Service::Plugin
            .reason(&json!({"state":"blocked","reason":text}))
            .unwrap()
    };
    assert_eq!(
        reason("  Cannot\nfind\u{0} binary\n"),
        "Cannot\nfind binary"
    );
    assert!(reason("  ").contains("plugin"));
    for detail in [
        "Authorization: Bearer fake\nother sensitive material",
        "Password:\nsensitive",
        "https://example.invalid/?other=sensitive",
        "x\n-----BEGIN PRIVATE KEY-----\nsensitive",
        "detail\u{202e}sensitive",
        &"x".repeat(4097),
    ] {
        assert_eq!(reason(detail), OMITTED);
    }
}
