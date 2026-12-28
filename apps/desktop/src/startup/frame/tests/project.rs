use super::*;

#[test]
fn new_project_is_an_empty_sheet_only_on_the_plain_worktree_launch_screen() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = request(&dir);
    assert!(!read(&input).unwrap().new_project);
    input["cloneRepository"] = json!(true);
    assert!(read(&input).is_err());
    input["newProject"] = json!(true);
    let clone = read(&input).unwrap();
    assert!(clone.clone_repository && clone.opens_desk_overlay() && !clone.wants_picker());
    input["cloneRepository"] = json!("true");
    assert!(read(&input).is_err());
    input.as_object_mut().unwrap().remove("cloneRepository");
    input["newProject"] = json!(true);
    let frame = read(&input).unwrap();
    assert!(frame.new_project && frame.opens_desk_overlay());
    assert!(!frame.uses_snapshot() && !frame.wants_picker());
    for key in [
        "settings",
        "bots",
        "palette",
        "models",
        "projects",
        "locations",
        "parameters",
        "inspector",
        "opening",
        "rename",
        "goToLine",
        "tools",
    ] {
        let mut bad = input.clone();
        bad[key] = json!(true);
        assert!(read(&bad).is_err(), "{key}");
        bad["cloneRepository"] = json!(true);
        assert!(read(&bad).is_err(), "{key} with clone");
    }
    for (key, value) in [
        ("project", json!(PROJECT)),
        ("tab", json!(PROJECT)),
        ("file", json!(PROJECT)),
        ("draft", json!("hello")),
        ("folders", json!(["private"])),
        ("newProject", json!("yes")),
    ] {
        let mut bad = input.clone();
        bad[key] = value;
        assert!(read(&bad).is_err(), "{key}");
    }
}

const PROJECT: &str = "aa7a394c-fe11-49c9-85c2-02d426d269fe";

#[test]
fn selected_projects_keep_the_new_chat_draft_and_choice_with_any_one_picker() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = request(&dir);
    input["project"] = json!(PROJECT.to_ascii_uppercase());
    let plain = read(&input).unwrap();
    assert_eq!(plain.project.unwrap().to_string(), PROJECT);
    assert!(!plain.wants_picker());

    input["draft"] = json!("A draft\n");
    input["launch"] = json!({"harness":"studio","model":"spark","effort":"max"});
    input["variants"] = json!([{
        "width":640, "height":540, "scale":2, "dark":true,
        "output":dir.path().join("frame-640x540-2x-dark.png")
    }]);
    for picker in ["models", "projects", "locations"] {
        let mut selected = input.clone();
        selected[picker] = json!(true);
        let frame = read(&selected).unwrap();
        assert!(frame.wants_picker());
        assert_eq!(frame.project, plain.project);
        assert_eq!(frame.draft.as_deref(), Some("A draft\n"));
        assert_eq!(frame.launch.unwrap().effort.as_deref(), Some("max"));
        assert_eq!(frame.variants.len(), 1);
    }
}

#[test]
fn the_renderer_accepts_only_a_single_project_uuid_and_an_optional_location_switch() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = request(&dir);
    input["locations"] = json!(true);
    assert!(
        read(&input)
            .err()
            .unwrap()
            .to_string()
            .contains("--project")
    );
    input["project"] = json!(PROJECT);
    let spec = read(&input).unwrap();
    assert!(spec.locations && spec.wants_overlay() && !spec.opens_desk_overlay());

    let encoded = serde_json::to_string(&input).unwrap();
    for key in ["project", "locations"] {
        let duplicate = format!(r#"{{"{key}":{},{}"#, input[key], &encoded[1..]);
        assert!(Frame::read(duplicate.as_bytes()).is_err(), "{key}");
    }
    for (key, value) in [
        ("models", json!(true)),
        ("projects", json!(true)),
        ("locations", Value::Null),
        ("locations", json!("true")),
        ("locations", json!(1)),
        ("projectId", json!(PROJECT)),
        ("projectPicker", json!(1)),
        ("cwd", json!("/tmp")),
        ("newWorktree", json!(true)),
        ("defaultRunLocation", json!("projectDirectory")),
        ("locations", json!({"branch":"main"})),
    ] {
        let mut bad = input.clone();
        bad[key] = value;
        assert!(read(&bad).is_err(), "{key}");
    }

    input.as_object_mut().unwrap().remove("locations");
    for value in [
        Value::Null,
        json!(true),
        json!([PROJECT]),
        json!({"id":PROJECT}),
        json!(""),
        json!(PROJECT.replace('-', "")),
        json!(format!("{{{PROJECT}}}")),
        json!(format!("urn:uuid:{PROJECT}")),
    ] {
        input["project"] = value;
        assert!(read(&input).is_err());
    }
}

#[test]
fn direct_project_requests_reject_other_targets_and_overlays_before_loading_inputs() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = compact_request(&dir);
    input["project"] = json!(PROJECT);
    for (key, value) in [
        ("tab", json!(PROJECT)),
        ("file", json!(PROJECT)),
        ("archive", json!(PROJECT)),
        ("thread", json!(PROJECT)),
        ("bots", json!(true)),
        ("palette", json!(true)),
        ("rename", json!(true)),
        ("opening", json!(true)),
        ("lightbox", json!(true)),
        ("attachment", json!(dir.path().join("missing.png"))),
        ("sidebarDrawer", json!(true)),
        ("inspector", json!(true)),
        ("info", json!(true)),
        ("preview", json!(true)),
        ("worked", json!(PROJECT)),
        ("aboveBottom", json!(1)),
        ("tools", json!(true)),
    ] {
        let mut bad = input.clone();
        bad[key] = value;
        let reason = read(&bad).err().unwrap().to_string();
        assert!(reason.contains("--project"), "{key} produced {reason}");
    }
}
