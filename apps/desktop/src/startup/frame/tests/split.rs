use super::*;
use uuid::Uuid;

const PRIMARY: Uuid = Uuid::from_u128(0xab);
const RIGHT: Uuid = Uuid::from_u128(0xcd);

fn split(dir: &tempfile::TempDir, primary: &str) -> Value {
    let mut input = request(dir);
    input[primary] = json!(PRIMARY);
    input["splitWith"] = json!(RIGHT.to_string().to_ascii_uppercase());
    input
}

#[test]
fn both_split_modes_use_one_verified_snapshot_across_variants() {
    let dir = tempfile::tempdir().unwrap();
    for primary in ["tab", "file"] {
        let mut input = split(&dir, primary);
        input["inspector"] = json!(true);
        input["timings"] = json!(true);
        input["variants"] = json!([{
            "width":960, "height":540, "scale":2, "dark":true,
            "output":dir.path().join("frame-960x540-2x-dark.png")
        }]);
        let frame = read(&input).unwrap();
        assert!(frame.uses_snapshot() && frame.timings && !frame.sidebar_visible());
        assert_eq!(frame.inspector_tab(), Some(InspectorTab::Files));
        assert_eq!(frame.split_with, Some(RIGHT));
        assert_eq!(frame.tab, (primary == "tab").then_some(PRIMARY));
        assert_eq!(frame.file, (primary == "file").then_some(PRIMARY));

        input["variants"][0]["splitWith"] = json!(PRIMARY);
        assert!(read(&input).is_err());
        input.as_object_mut().unwrap().remove("variants");
        input.as_object_mut().unwrap().remove("splitWith");
        assert!(!read(&input).unwrap().uses_snapshot());
    }
}

#[test]
fn split_inspectors_follow_the_drawer_threshold_per_display() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = split(&dir, "file");
    input["inspector"] = json!(true);
    input["width"] = json!(959);
    input["scale"] = json!(2);
    assert!(read(&input).is_ok());
    input["width"] = json!(960);
    input["variants"] = json!([{
        "width":959, "height":540, "scale":2, "dark":true,
        "output":dir.path().join("frame-959x540-2x-dark.png")
    }]);
    assert!(read(&input).is_ok());
    input["inspector"] = json!(false);
    assert!(read(&input).is_ok());
}

#[test]
fn renderer_accepts_only_one_distinct_hyphenated_split_file_uuid() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = split(&dir, "tab");
    let encoded = serde_json::to_string(&input).unwrap();
    let duplicate = format!(r#"{{"splitWith":"{RIGHT}",{}"#, &encoded[1..]);
    assert!(Frame::read(duplicate.as_bytes()).is_err());
    for invalid in [
        Value::Null,
        json!(false),
        json!(123),
        json!([RIGHT]),
        json!({"file":RIGHT}),
        json!(""),
        json!(format!("file:{RIGHT}")),
        json!(RIGHT.simple().to_string()),
        json!(RIGHT.urn().to_string()),
    ] {
        input["splitWith"] = invalid;
        assert!(read(&input).is_err());
    }
    for target in ["tab", "file"] {
        let mut identical = split(&dir, target);
        identical[target] = json!(RIGHT);
        assert!(
            read(&identical)
                .err()
                .unwrap()
                .to_string()
                .contains("distinct")
        );
    }
}

#[test]
fn split_and_new_tab_requests_reject_conflicts_before_loading_private_inputs() {
    let dir = tempfile::tempdir().unwrap();
    let input = split(&dir, "tab");
    let mut new_tab = request(&dir);
    new_tab["tab"] = json!(PRIMARY);
    new_tab["newTab"] = json!("below");
    for conflict in [
        json!({"tab":null}),
        json!({"file":Uuid::from_u128(3)}),
        json!({"archive":PRIMARY}),
        json!({"bots":true}),
        json!({"thread":PRIMARY}),
        json!({"palette":true}),
        json!({"rename":true}),
        json!({"find":"private"}),
        json!({"goToLine":true}),
        json!({"sidebarDrawer":true}),
        json!({"info":true}),
        json!({"models":true}),
        json!({"projects":true}),
        json!({"parameters":true}),
        json!({"project":PRIMARY}),
        json!({"locations":true}),
        json!({"launch":{"harness":"studio","model":"small"}}),
        json!({"draft":"private"}),
        json!({"attachment":dir.path().join("missing.png")}),
        json!({"opening":true}),
        json!({"lightbox":true}),
        json!({"tab":null,"file":PRIMARY,"preview":true}),
        json!({"worked":PRIMARY}),
        json!({"tools":true}),
        json!({"toolResult":1}),
        json!({"aboveBottom":1}),
    ] {
        for (base, mode) in [(&input, "--split-with"), (&new_tab, "--new-tab")] {
            let mut bad = base.clone();
            bad.as_object_mut()
                .unwrap()
                .extend(conflict.as_object().unwrap().clone());
            let reason = read(&bad).err().unwrap().to_string();
            assert!(
                reason.contains(mode) && !reason.contains("private"),
                "{conflict} produced {reason}"
            );
        }
    }
    for key in [
        "splitFocus",
        "splitRatio",
        "splitWorkspace",
        "secondaryPane",
    ] {
        let mut bad = input.clone();
        bad[key] = json!(PRIMARY);
        assert!(read(&bad).is_err(), "{key}");
    }
}

#[test]
fn new_tab_uses_one_snapshot_for_each_placement_and_display() {
    let dir = tempfile::tempdir().unwrap();
    for (name, placement) in [
        ("tab", NewTab::Tab),
        ("right", NewTab::Right),
        ("below", NewTab::Below),
    ] {
        for target in ["tab", "file"] {
            let mut input = request(&dir);
            input[target] = json!(PRIMARY);
            input["newTab"] = json!(name);
            input["inspector"] = json!(true);
            input["timings"] = json!(true);
            input["variants"] = json!([{
                "width":640, "height":520, "scale":2, "dark":true,
                "output":dir.path().join("frame-640x520-2x-dark.png")
            }]);
            let frame = read(&input).unwrap();
            assert_eq!(frame.new_tab, Some(placement));
            assert!(frame.uses_snapshot() && frame.timings && !frame.sidebar_visible());
            assert_eq!(frame.inspector_tab(), Some(InspectorTab::Files));
            assert!(!frame.wants_picker() && !frame.wants_overlay());

            input["variants"][0]["newTab"] = json!("right");
            assert!(read(&input).is_err());
        }
    }
}

#[test]
fn new_tab_accepts_only_a_single_placement_without_client_supplied_picker_state() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = request(&dir);
    input["tab"] = json!(PRIMARY);
    for invalid in [
        Value::Null,
        json!(true),
        json!(1),
        json!(""),
        json!("down"),
        json!("Right"),
        json!(["tab"]),
        json!({"right":null}),
    ] {
        input["newTab"] = invalid;
        assert!(read(&input).is_err());
    }
    input["newTab"] = json!("right");
    let encoded = serde_json::to_string(&input).unwrap();
    let duplicate = format!(r#"{{"newTab":"below",{}"#, &encoded[1..]);
    assert!(Frame::read(duplicate.as_bytes()).is_err());
    for key in [
        "splitWith",
        "newTabView",
        "paneFocus",
        "localTabs",
        "workspace",
    ] {
        let mut bad = input.clone();
        bad[key] = json!(RIGHT);
        assert!(read(&bad).is_err(), "{key}");
    }
}
