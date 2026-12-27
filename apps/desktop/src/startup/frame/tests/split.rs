use super::*;
use uuid::Uuid;

const PRIMARY: Uuid = Uuid::from_u128(0xab);
const RIGHT: Uuid = Uuid::from_u128(0xcd);
const LAYOUTS: [(&str, FileLayout); 2] = [
    ("splitWith", FileLayout::Split(RIGHT)),
    ("floatWith", FileLayout::Float(RIGHT)),
];

fn with_file(dir: &tempfile::TempDir, primary: &str, field: &str) -> Value {
    let mut input = request(dir);
    input[primary] = json!(PRIMARY);
    input[field] = json!(RIGHT.to_string().to_ascii_uppercase());
    input
}

#[test]
fn split_and_floating_files_use_one_verified_snapshot_across_variants() {
    let dir = tempfile::tempdir().unwrap();
    for (field, layout) in LAYOUTS {
        for primary in ["tab", "file"] {
            let mut input = with_file(&dir, primary, field);
            input["inspector"] = json!(true);
            input["timings"] = json!(true);
            input["variants"] = json!([{
                "width":960, "height":540, "scale":2, "dark":true,
                "output":dir.path().join("frame-960x540-2x-dark.png")
            }]);
            let frame = read(&input).unwrap();
            assert!(frame.uses_snapshot() && frame.timings && !frame.sidebar_visible());
            assert_eq!(frame.inspector_tab(), Some(InspectorTab::Files));
            assert_eq!(frame.file_layout(), Some(layout));
            assert_eq!(frame.tab, (primary == "tab").then_some(PRIMARY));
            assert_eq!(frame.file, (primary == "file").then_some(PRIMARY));

            input["variants"][0][field] = json!(PRIMARY);
            assert!(read(&input).is_err());
            input.as_object_mut().unwrap().remove("variants");
            input.as_object_mut().unwrap().remove(field);
            assert!(!read(&input).unwrap().uses_snapshot());
        }
    }
}

#[test]
fn split_inspectors_follow_the_drawer_threshold_per_display() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = with_file(&dir, "file", "splitWith");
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
fn renderer_accepts_only_one_distinct_hyphenated_secondary_file_uuid() {
    let dir = tempfile::tempdir().unwrap();
    for (field, _) in LAYOUTS {
        let mut input = with_file(&dir, "tab", field);
        let encoded = serde_json::to_string(&input).unwrap();
        let duplicate = format!(r#"{{"{field}":"{RIGHT}",{}"#, &encoded[1..]);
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
            input[field] = invalid;
            assert!(read(&input).is_err());
        }
        for target in ["tab", "file"] {
            let mut identical = with_file(&dir, target, field);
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
}

#[test]
fn layout_requests_reject_conflicts_before_loading_private_inputs() {
    let dir = tempfile::tempdir().unwrap();
    let input = with_file(&dir, "tab", "splitWith");
    let floating = with_file(&dir, "tab", "floatWith");
    let mut new_tab = request(&dir);
    new_tab["tab"] = json!(PRIMARY);
    let mut side_chat = new_tab.clone();
    side_chat["sideChat"] = json!("right");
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
        for (base, mode) in [
            (&input, "--split-with"),
            (&floating, "--float-with"),
            (&new_tab, "--new-tab"),
            (&side_chat, "--side-chat"),
        ] {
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
fn floating_a_file_excludes_other_layout_actions_and_custom_geometry() {
    let dir = tempfile::tempdir().unwrap();
    let input = with_file(&dir, "file", "floatWith");
    for (key, value) in [
        ("splitWith", json!(Uuid::from_u128(3))),
        ("newTab", json!("right")),
        ("sideChat", json!("tab")),
        ("floatFrame", json!({"x":0,"y":0,"width":420,"height":480})),
    ] {
        let mut bad = input.clone();
        bad[key] = value;
        assert!(read(&bad).is_err(), "{key}");
    }
}

#[test]
fn new_tab_and_side_chat_use_one_snapshot_for_each_placement_and_display() {
    let dir = tempfile::tempdir().unwrap();
    for (name, placement) in [
        ("tab", NewTab::Tab),
        ("right", NewTab::Right),
        ("below", NewTab::Below),
    ] {
        for target in ["tab", "file"] {
            let mut input = request(&dir);
            input[target] = json!(PRIMARY);
            input["inspector"] = json!(true);
            input["timings"] = json!(true);
            input["variants"] = json!([{
                "width":640, "height":520, "scale":2, "dark":true,
                "output":dir.path().join("frame-640x520-2x-dark.png")
            }]);
            for (field, layout) in [
                ("newTab", TabLayout::Picker(placement)),
                ("sideChat", TabLayout::SideChat(placement)),
            ] {
                let mut selected = input.clone();
                selected[field] = json!(name);
                let frame = read(&selected).unwrap();
                assert_eq!(frame.tab_layout(), Some(layout));
                assert!(frame.uses_snapshot() && frame.timings && !frame.sidebar_visible());
                assert_eq!(frame.inspector_tab(), Some(InspectorTab::Files));
                assert!(!frame.wants_picker() && !frame.wants_overlay());

                selected["variants"][0][field] = json!("right");
                assert!(read(&selected).is_err());
            }
        }
    }
}

#[test]
fn new_tab_and_side_chat_accept_one_placement_without_caller_supplied_state() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = request(&dir);
    input["tab"] = json!(PRIMARY);
    for field in ["newTab", "sideChat"] {
        check_placement(input.clone(), field);
    }
    input["newTab"] = json!("below");
    input["sideChat"] = json!("right");
    assert!(read(&input).is_err());
}

fn check_placement(mut input: Value, field: &str) {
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
        input[field] = invalid;
        assert!(read(&input).is_err());
    }
    input[field] = json!("right");
    let encoded = serde_json::to_string(&input).unwrap();
    let duplicate = format!(r#"{{"{field}":"below",{}"#, &encoded[1..]);
    assert!(Frame::read(duplicate.as_bytes()).is_err());
    for key in [
        "splitWith",
        "newTabView",
        "paneFocus",
        "localTabs",
        "workspace",
        "checkoutId",
        "reservation",
        "sideChatView",
    ] {
        let mut bad = input.clone();
        bad[key] = json!(RIGHT);
        assert!(read(&bad).is_err(), "{key}");
    }
}
