use super::*;

const PANE: &str = "21bbdf96-4b72-4816-afe3-4c70a8de6eb5";

#[test]
fn archive_frames_pin_one_pane_in_the_verified_worktree_snapshot() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = compact_request(&dir);
    input["archive"] = json!(PANE.to_ascii_uppercase());
    let compact = read(&input).unwrap();
    assert_eq!(compact.archive.unwrap().to_string(), PANE);
    assert!(compact.uses_snapshot() && !compact.sidebar_visible());

    input["width"] = json!(980);
    input["dark"] = json!(true);
    input["scale"] = json!(2);
    let docked = read(&input).unwrap();
    assert!(docked.sidebar_visible() && docked.dark);
    input["sidebar"] = json!(false);
    assert!(!read(&input).unwrap().sidebar_visible());

    let encoded = serde_json::to_string(&input).unwrap();
    let duplicate = format!(r#"{{"archive":"{PANE}",{}"#, &encoded[1..]);
    assert!(Frame::read(duplicate.as_bytes()).is_err());
    for invalid in [
        Value::Null,
        json!(true),
        json!([PANE]),
        json!(""),
        json!(PANE.replace('-', "")),
        json!(format!("urn:uuid:{PANE}")),
    ] {
        input["archive"] = invalid;
        assert!(read(&input).is_err());
    }
}

#[test]
fn direct_archive_requests_reject_other_targets_and_controls_before_loading_inputs() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = compact_request(&dir);
    input["archive"] = json!(PANE);
    for (key, value) in [
        ("tab", json!(PANE)),
        ("file", json!(PANE)),
        ("bots", json!(true)),
        ("thread", json!(PANE)),
        ("palette", json!(true)),
        ("rename", json!(true)),
        ("sidebarDrawer", json!(true)),
        ("inspector", json!(true)),
        ("info", json!(true)),
        ("preview", json!(true)),
        ("models", json!(true)),
        ("launch", json!({"harness":"studio","model":"small"})),
        ("opening", json!(true)),
        ("lightbox", json!(true)),
        ("draft", json!("draft")),
        ("attachment", json!(dir.path().join("missing.png"))),
        ("worked", json!(PANE)),
        ("tools", json!(true)),
        ("aboveBottom", json!(1)),
    ] {
        let mut conflict = input.clone();
        conflict[key] = value;
        let reason = read(&conflict).err().unwrap().to_string();
        assert!(reason.contains("--tab archive:"), "{key} produced {reason}");
    }
}
