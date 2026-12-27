use super::*;

#[test]
fn rename_is_opt_in_for_a_single_chat_or_file_with_the_normal_sidebar() {
    let dir = tempfile::tempdir().unwrap();
    let id = uuid::Uuid::from_u128(1);
    let mut input = compact_request(&dir);
    input["tab"] = json!(id);
    assert!(!read(&input).unwrap().rename);

    input["rename"] = json!(true);
    let chat = read(&input).unwrap();
    assert!(chat.rename && !chat.sidebar_visible());
    assert_eq!((chat.tab, chat.file), (Some(id), None));

    input["tab"] = Value::Null;
    input["file"] = json!(id);
    input["width"] = json!(720);
    input["dark"] = json!(true);
    input["scale"] = json!(2);
    let file = read(&input).unwrap();
    assert!(file.rename && file.sidebar_visible() && file.dark);
    assert_eq!((file.tab, file.file), (None, Some(id)));
}

#[test]
fn direct_rename_requests_reject_new_chat_ambiguous_tabs_and_competing_views() {
    let dir = tempfile::tempdir().unwrap();
    let id = uuid::Uuid::from_u128(1);
    let mut input = compact_request(&dir);
    input["rename"] = json!(true);
    input["tab"] = json!(id);
    for conflict in [
        json!({"tab":null}),
        json!({"file":id}),
        json!({"bots":true}),
        json!({"palette":true}),
        json!({"thread":id}),
        json!({"sidebarDrawer":true}),
        json!({"inspector":true}),
        json!({"info":true}),
        json!({"tab":null,"file":id,"preview":true}),
        json!({"models":true}),
        json!({"launch":{"harness":"studio","model":"small"}}),
        json!({"opening":true}),
        json!({"lightbox":true}),
        json!({"draft":"hello"}),
        json!({"attachment":dir.path().join("missing.png")}),
        json!({"worked":id}),
        json!({"tools":true}),
        json!({"aboveBottom":1}),
    ] {
        let mut bad = input.clone();
        bad.as_object_mut()
            .unwrap()
            .extend(conflict.as_object().unwrap().clone());
        let error = read(&bad).err().unwrap();
        assert!(
            error.to_string().contains("--rename"),
            "{conflict}: {error}"
        );
    }
}

#[test]
fn rename_accepts_no_replacement_name_workspace_override_or_submit_instruction() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = request(&dir);
    input["tab"] = json!(uuid::Uuid::from_u128(1));
    input["rename"] = json!(true);
    let encoded = serde_json::to_string(&input).unwrap();
    let duplicate = format!(r#"{{"rename":true,{}"#, &encoded[1..]);
    assert!(Frame::read(duplicate.as_bytes()).is_err());
    for (key, value) in [
        ("rename", Value::Null),
        ("rename", json!("replacement")),
        ("rename", json!({"name":"replacement"})),
        ("workspace", json!("other")),
        ("name", json!("replacement")),
        ("submit", json!(true)),
    ] {
        let mut bad = input.clone();
        bad[key] = value;
        assert!(read(&bad).is_err(), "{key}");
    }
}
