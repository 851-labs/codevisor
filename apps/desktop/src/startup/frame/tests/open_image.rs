use super::*;
use uuid::Uuid;

const ANCHOR: Uuid = Uuid::from_u128(0xab);

fn image_request(dir: &tempfile::TempDir) -> Value {
    let mut input = request(dir);
    input["file"] = json!(ANCHOR.to_string().to_ascii_uppercase());
    input["openImage"] = json!("Paper #2.webp");
    input
}

#[test]
fn image_frames_keep_the_file_anchor_and_one_snapshot_across_displays() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = image_request(&dir);
    input["timings"] = json!(true);
    input["dark"] = json!(true);
    input["inspector"] = json!(true);
    input["variants"] = json!([{
        "width":640, "height":520, "scale":2, "dark":false,
        "output":dir.path().join("frame-640x520-2x-light.png")
    }]);
    for name in ["image.PNG", "image.jpg", "image.JpEg", "Étude #2 🌱.WeBp"] {
        input["openImage"] = json!(name);
        let frame = read(&input).unwrap();
        assert!(frame.uses_snapshot() && frame.dark && frame.timings);
        assert_eq!(frame.file, Some(ANCHOR));
        assert_eq!(frame.open_image.as_ref().unwrap().name(), name);
        assert_eq!(frame.inspector_tab(), Some(InspectorTab::Files));
        assert!(!frame.sidebar_visible() && !frame.has_draft());
    }
    input["variants"][0]["openImage"] = json!("other.png");
    assert!(read(&input).is_err());
    input.as_object_mut().unwrap().remove("variants");
    input.as_object_mut().unwrap().remove("openImage");
    assert!(!read(&input).unwrap().uses_snapshot());
}

#[test]
fn direct_requests_accept_only_a_single_visible_image_basename_after_json_decoding() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = image_request(&dir);
    input["openImage"] = json!(format!("{}a.png", "é".repeat(125)));
    assert!(read(&input).is_ok());
    for invalid in [
        Value::Null,
        json!(true),
        json!(42),
        json!(["image.png"]),
        json!({"name":"image.png"}),
        json!(""),
        json!(".png"),
        json!(".private.png"),
        json!(" photo.jpg"),
        json!("photo.jpg "),
        json!("\u{a0}photo.jpg"),
        json!("/private.png"),
        json!("./private.png"),
        json!("../private.png"),
        json!("nested/private.png"),
        json!(r"nested\private.png"),
        json!("dir:private.png"),
        json!("https://host/private.png"),
        json!("a\u{0}.png"),
        json!("a\n.png"),
        json!("a\u{85}.png"),
        json!("a\u{2028}.png"),
        json!("a\u{202e}.png"),
        json!("a\u{feff}.png"),
        json!("photo.png.svg"),
        json!("photo.gif"),
        json!(format!("{}.jpg", "é".repeat(126))),
    ] {
        input["openImage"] = invalid.clone();
        let error = read(&input).err().unwrap();
        assert!(!format!("{error:#}").contains("private"), "{invalid}");
    }
}

#[test]
fn image_frames_require_an_unambiguous_worktree_and_file_selector() {
    let dir = tempfile::tempdir().unwrap();
    let input = image_request(&dir);
    let mut missing = input.clone();
    missing.as_object_mut().unwrap().remove("file");
    assert!(read(&missing).is_err());
    missing["tab"] = json!(ANCHOR);
    assert!(read(&missing).is_err());

    for conflict in [
        json!({"file":null}),
        json!({"file":ANCHOR.simple().to_string()}),
        json!({"file":ANCHOR.urn().to_string()}),
        json!({"file":format!("file:{ANCHOR}")}),
        json!({"tab":null}),
        json!({"tab":ANCHOR}),
        json!({"port":0}),
        json!({"pid":0}),
        json!({"bootId":""}),
        json!({"settings":true,"port":0,"pid":0,"bootId":""}),
        json!({"imageTab":ANCHOR}),
        json!({"imagePath":"/private.png"}),
        json!({"checkoutId":"other"}),
    ] {
        let mut bad = input.clone();
        bad.as_object_mut()
            .unwrap()
            .extend(conflict.as_object().unwrap().clone());
        assert!(read(&bad).is_err(), "{conflict}");
    }
    let encoded = serde_json::to_string(&input).unwrap();
    for duplicate in [
        r#""openImage":"other.png""#.to_owned(),
        format!(r#""file":"{ANCHOR}""#),
    ] {
        let bytes = format!("{{{duplicate},{}", &encoded[1..]);
        assert!(Frame::read(bytes.as_bytes()).is_err());
    }
}

#[test]
fn competing_inputs_and_layouts_fail_before_accessing_an_attachment_or_output() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = image_request(&dir);
    input["output"] = json!("not-a-png");
    for conflict in [
        json!({"newTab":"tab"}),
        json!({"sideChat":"right"}),
        json!({"splitWith":Uuid::from_u128(2)}),
        json!({"floatWith":Uuid::from_u128(2)}),
        json!({"archive":ANCHOR}),
        json!({"bots":true}),
        json!({"thread":ANCHOR}),
        json!({"palette":true}),
        json!({"rename":true}),
        json!({"find":"private"}),
        json!({"goToLine":true}),
        json!({"preview":true}),
        json!({"sidebarDrawer":true}),
        json!({"info":true}),
        json!({"models":true}),
        json!({"projects":true}),
        json!({"parameters":true}),
        json!({"project":ANCHOR}),
        json!({"locations":true}),
        json!({"launch":{"harness":"local","model":"small"}}),
        json!({"draft":"private"}),
        json!({"attachment":dir.path().join("missing.png")}),
        json!({"opening":true}),
        json!({"lightbox":true}),
        json!({"worked":ANCHOR}),
        json!({"tools":true}),
        json!({"toolResult":1}),
        json!({"aboveBottom":1}),
    ] {
        let mut bad = input.clone();
        bad.as_object_mut()
            .unwrap()
            .extend(conflict.as_object().unwrap().clone());
        let message = read(&bad).err().unwrap().to_string();
        assert!(
            message.contains("--open-image") && !message.contains("private"),
            "{conflict}: {message}"
        );
    }
}
