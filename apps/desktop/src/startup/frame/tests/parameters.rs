use super::*;

fn parameters(dir: &tempfile::TempDir) -> Value {
    let mut input = compact_request(dir);
    input["launch"] = json!({"harness":"studio","model":"lab/spark"});
    input["parameters"] = json!(true);
    input
}

#[test]
fn the_parameter_picker_uses_the_new_chat_choice_with_or_without_a_project() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = parameters(&dir);
    let frame = read(&input).unwrap();
    assert!(frame.parameters && frame.wants_picker() && frame.wants_overlay());
    assert!(!frame.opens_desk_overlay() && !frame.models && !frame.uses_snapshot());
    assert!(frame.launch.unwrap().effort.is_none());

    let project = uuid::Uuid::from_u128(7);
    input["project"] = json!(project);
    input["launch"]["effort"] = json!("max");
    input["draft"] = json!("A draft\n");
    input["variants"] = json!([{
        "width":640, "height":540, "scale":2, "dark":true,
        "output":dir.path().join("frame-640x540-2x-dark.png")
    }]);
    let selected = read(&input).unwrap();
    assert_eq!(selected.project, Some(project));
    assert_eq!(selected.draft.as_deref(), Some("A draft\n"));
    assert_eq!(selected.launch.unwrap().effort.as_deref(), Some("max"));
    assert_eq!(selected.variants.len(), 1);

    input.as_object_mut().unwrap().remove("parameters");
    let plain = read(&input).unwrap();
    assert!(!plain.wants_picker() && !plain.wants_overlay());
}

#[test]
fn direct_parameter_requests_require_a_model_and_cannot_supply_picker_state() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = parameters(&dir);
    let encoded = serde_json::to_string(&input).unwrap();
    let duplicate = format!(r#"{{"parameters":true,{}"#, &encoded[1..]);
    assert!(Frame::read(duplicate.as_bytes()).is_err());
    for (key, value) in [
        ("parameters", Value::Null),
        ("parameters", json!("true")),
        ("parameters", json!({"effort":"max"})),
        ("newChatPicker", json!(1)),
        ("launch", json!({"model":"lab/spark"})),
        ("launch", json!({"harness":"studio","model":""})),
    ] {
        let mut bad = input.clone();
        bad[key] = value;
        assert!(read(&bad).is_err(), "{key}");
    }
    input.as_object_mut().unwrap().remove("launch");
    let reason = read(&input).err().unwrap().to_string();
    assert!(reason.contains("--harness") && reason.contains("--model"));
}

#[test]
fn parameter_frames_exclude_other_destinations_and_overlays_before_loading_inputs() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = parameters(&dir);
    input["draft"] = json!("A draft");
    let id = uuid::Uuid::from_u128(7);
    for (key, value) in [
        ("models", json!(true)),
        ("projects", json!(true)),
        ("locations", json!(true)),
        ("tab", json!(id)),
        ("file", json!(id)),
        ("archive", json!(id)),
        ("bots", json!(true)),
        ("thread", json!(id)),
        ("palette", json!(true)),
        ("rename", json!(true)),
        ("opening", json!(true)),
        ("attachment", json!(dir.path().join("missing.png"))),
        ("lightbox", json!(true)),
        ("sidebarDrawer", json!(true)),
        ("inspector", json!(true)),
        ("info", json!(true)),
        ("preview", json!(true)),
        ("worked", json!(id)),
        ("tools", json!(true)),
        ("aboveBottom", json!(1)),
    ] {
        let mut bad = input.clone();
        if key == "locations" {
            bad["project"] = json!(id);
        }
        bad[key] = value;
        let reason = read(&bad).err().unwrap().to_string();
        assert!(reason.contains("--parameters"), "{key} produced {reason}");
    }
}
