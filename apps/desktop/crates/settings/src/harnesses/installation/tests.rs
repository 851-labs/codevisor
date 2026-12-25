use super::*;

fn harness(version: Value, installed: Value, latest: Value, origin: Value) -> Harness {
    serde_json::from_value(json!({
        "id": "codex", "name": "Codex", "symbolName": "chevron", "enabled": true,
        "readiness": {"state":"ready","version":version},
        "updateInfo": {
            "installedVersion": installed, "latestVersion": latest,
            "installOrigin": origin, "updateAvailable":false,
            "checkedAt":"2026-12-25T04:56:00.125Z"
        }
    }))
    .unwrap()
}

#[test]
fn catalog_sources_do_not_assume_a_specific_app_name() {
    for (source, title) in [
        ("brew", "Homebrew"),
        ("npm", "npm"),
        ("curl", "Installer script"),
        ("appBundle", "Desktop app"),
        ("standalone", "Standalone binary"),
        ("uv", "uv"),
        ("unrecognized", "Unknown"),
    ] {
        let h = harness(json!("1"), json!("1"), json!("1"), json!(source));
        assert_eq!(h.origin(), Some(title));
        assert_eq!(
            h.checked().as_deref(),
            Some("Last checked 2026-12-25 at 04:56 UTC")
        );
    }
}

#[test]
fn binary_version_takes_precedence_and_source_can_be_missing() {
    let h = harness(json!("1"), json!("1.1"), json!("2"), Value::Null);
    assert_eq!(h.binary_version(), Some("1"));
    assert_eq!(h.origin(), None);
    let fallback = harness(json!("  "), json!("2"), Value::Null, Value::Null);
    assert_eq!(fallback.binary_version(), Some("2"));
}

#[test]
fn unknown_versions_never_look_current() {
    let h = harness(Value::Null, Value::Null, json!("2"), json!("brew"));
    assert_eq!(h.binary_version(), None);
    assert!(!h.checked_current());
    let h = harness(json!("2"), json!("2"), Value::Null, json!("curl"));
    assert!(!h.checked_current());
    let h = harness(json!("2"), json!("2"), json!("2"), json!("npm"));
    assert!(h.checked_current());
}

#[test]
fn only_mark_the_version_that_was_actually_checked_current() {
    for installed in [Value::Null, json!(" "), json!("1.0")] {
        assert!(!harness(json!("2"), installed, json!("2"), json!("npm")).checked_current());
    }
    let bundled = harness(
        json!("0.180"),
        json!("2026"),
        json!("2026"),
        json!("appBundle"),
    );
    assert!(bundled.checked_current());
    let unknown = harness(
        json!("0.180"),
        Value::Null,
        json!("2026"),
        json!("appBundle"),
    );
    assert!(!unknown.checked_current());
}
