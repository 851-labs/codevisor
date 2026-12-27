use super::*;

#[test]
fn info_uses_the_inspector_breakpoint_for_code_and_bot_conversations() {
    let dir = tempfile::tempdir().unwrap();
    let id = uuid::Uuid::from_u128(1);
    for target in [
        json!({"tab":id}),
        json!({"file":id,"preview":true}),
        json!({"bots":true}),
        json!({"bots":true,"thread":id}),
    ] {
        let mut input = compact_request(&dir);
        input
            .as_object_mut()
            .unwrap()
            .extend(target.as_object().unwrap().clone());
        assert_eq!(read(&input).unwrap().inspector_tab(), None);
        input["info"] = json!(true);
        input["scale"] = json!(2);
        for width in [719, 959, 960] {
            input["width"] = json!(width);
            let frame = read(&input).unwrap();
            assert_eq!(frame.inspector_tab(), Some(InspectorTab::Info));
            assert_eq!(frame.inspector_drawer(), width < 960);
            assert_eq!(frame.sidebar_visible(), width >= 720);
        }
    }
}

#[test]
fn direct_info_requests_reject_new_chat_invalid_flags_and_competing_panels() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = compact_request(&dir);
    input["info"] = json!(true);
    assert!(read(&input).is_err());
    input["tab"] = json!(uuid::Uuid::nil());
    for (key, value) in [
        ("info", Value::Null),
        ("info", json!("true")),
        ("inspector", json!(true)),
        ("sidebarDrawer", json!(true)),
    ] {
        let mut conflict = input.clone();
        conflict[key] = value;
        assert!(read(&conflict).is_err(), "{key}");
    }
}
