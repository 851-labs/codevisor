use super::*;

fn info() -> Info {
    serde_json::from_value(json!({
        "appName":"Editor", "bundlePath":"/Applications/Editor.app",
        "installedVersion":"2", "latestVersion":"3", "updateAvailable":true
    }))
    .unwrap()
}

#[test]
fn update_action_requires_both_versions_and_a_matching_app() {
    let original = info();
    assert_eq!(original.update(), Some(("2", "3")));
    assert_eq!(original.summary(), "2 → 3 available");
    assert!(original.matches(&info()));
    let mut revised = info();
    revised.latest_version = Some("4".into());
    assert!(!original.matches(&revised));
    revised = info();
    revised.bundle_path = "/Users/test/Applications/Editor.app".into();
    assert!(!original.matches(&revised));
    revised = info();
    revised.installed_version = Some("2.5".into());
    assert!(!original.matches(&revised));
    revised = info();
    revised.update_available = false;
    assert!(!original.matches(&revised));
    assert_eq!(revised.update(), None);
}

#[test]
fn incomplete_reports_are_informational_only() {
    let mut report = info();
    report.latest_version = None;
    assert_eq!(report.summary(), "2 · Latest version unavailable");
    assert!(!report.matches(&report));
    report.installed_version = None;
    assert_eq!(report.summary(), "Version unknown");
    assert!(report.update().is_none());
    report = info();
    report.latest_version = Some("2".into());
    assert!(report.update().is_none());
    assert_eq!(report.summary(), "2 · Update status unavailable");
}

#[test]
fn invalid_paths_or_multiline_reviews_are_rejected() {
    for invalid in [
        "Editor.app",
        "/Bad.app/../Editor.app",
        "/Applications/Other.app",
        "/Applications/Editor.app/",
    ] {
        let mut report = info();
        report.bundle_path = invalid.into();
        assert!(!report.valid());
    }
    for bad in ["", "  ", "new\nversion", "2\u{202e}6"] {
        let mut report = info();
        report.latest_version = Some(bad.into());
        assert!(!report.valid());
    }
    assert!(info().valid());
}

#[test]
fn review_cannot_follow_a_new_page_or_replacement_machine() {
    let (routes, machine) = crate::updates::tests::machine();
    let client = machine.host.client().unwrap();
    let app = BundledApp {
        info: info(),
        host: machine.host,
        harness: "codex".into(),
    };
    let page = Page::Harness("codex".into());
    assert!(app.current(&client, &page));
    assert!(app.review().is_some());
    assert!(!app.current(&client, &Page::Harness("other".into())));
    assert!(!app.current(&client, &Page::Tab(SettingsTab::Updates)));
    let replacement = Client::new(client.base_url(), None).unwrap();
    assert!(!app.current(&replacement, &page));
    routes.replace(vec![("source".into(), replacement.clone())]);
    assert!(!app.current(&client, &page));
    assert!(!app.current(&replacement, &page));
}

#[test]
fn busy_or_mismatched_harness_does_not_admit_an_app_update() {
    for phase in [
        "idle",
        "failed",
        "pendingUpdate",
        "installing",
        "updating",
        "uninstalling",
        "unknown",
    ] {
        let harness: harness::Harness = serde_json::from_value(json!({
            "id":"codex", "name":"Codex", "lifecycle":{"phase":phase}
        }))
        .unwrap();
        assert_eq!(
            harness.permits_app_update("codex"),
            matches!(phase, "idle" | "failed")
        );
        assert!(!harness.permits_app_update("other"));
    }
    assert_eq!(
        endpoint("test & tool"),
        "/v1/harnesses/test%20%26%20tool/bundled-app"
    );
}
