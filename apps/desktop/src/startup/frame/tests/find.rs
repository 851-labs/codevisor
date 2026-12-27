use super::*;

#[test]
fn find_is_optional_and_preserves_exact_utf8_in_chat_and_file_variants() {
    let dir = tempfile::tempdir().unwrap();
    let id = uuid::Uuid::from_u128(1);
    let mut input = request(&dir);
    input["tab"] = json!(id);
    assert!(read(&input).unwrap().find.is_none());

    input["find"] = json!("  Élan 🌿 e\u{301}  ");
    input["timings"] = json!(true);
    input["variants"] = json!([{
        "width":420, "height":320, "scale":2, "dark":true,
        "output":dir.path().join("frame-420x320-2x-dark.png")
    }]);
    let chat = read(&input).unwrap();
    assert_eq!(chat.find.as_deref(), Some("  Élan 🌿 e\u{301}  "));
    assert!(chat.timings && !chat.sidebar_visible());

    input["tab"] = Value::Null;
    input["file"] = json!(id);
    input["sidebar"] = json!(true);
    for query in [
        "x".to_owned(),
        "\u{feff} text ".to_owned(),
        "🌿".repeat(128),
    ] {
        input["find"] = json!(query);
        let file = read(&input).unwrap();
        assert_eq!(file.find.as_ref(), Some(&query));
        assert!(file.sidebar_visible());
    }
    input["variants"][0]["find"] = json!("other");
    assert!(read(&input).is_err());
}

#[test]
fn find_requires_a_nonblank_single_line_within_the_byte_limit() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = request(&dir);
    input["tab"] = json!(uuid::Uuid::from_u128(1));
    let too_long = format!("{}x", "🌿".repeat(128));
    for invalid in ["", " \u{a0}\u{2003} ", "\u{feff} ", too_long.as_str()] {
        input["find"] = json!(invalid);
        assert!(read(&input).is_err());
    }
    let forbidden = ('\0'..='\u{1f}')
        .chain('\u{7f}'..='\u{9f}')
        .chain(['\u{2028}', '\u{2029}']);
    for character in forbidden {
        input["find"] = json!(format!("private{character}text"));
        let error = read(&input).err().unwrap().to_string();
        assert!(error.contains("--find-stdin") && !error.contains("private"));
    }
}

#[test]
fn malformed_find_requests_never_echo_the_query() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = request(&dir);
    input["tab"] = json!(uuid::Uuid::from_u128(1));
    for invalid in [
        Value::Null,
        json!(false),
        json!(1),
        json!({"text":"private"}),
    ] {
        input["find"] = invalid;
        assert!(!read(&input).err().unwrap().to_string().contains("private"));
    }

    input["find"] = json!("private!");
    let encoded = serde_json::to_string(&input).unwrap();
    let duplicate = format!(r#"{{"find":"second",{}"#, &encoded[1..]);
    let mut malformed = encoded.into_bytes();
    let last = malformed.iter().position(|byte| *byte == b'!').unwrap();
    malformed[last] = 0xff;
    for bytes in [duplicate.as_bytes(), malformed.as_slice()] {
        let error = Frame::read(bytes).err().unwrap().to_string();
        assert!(!error.contains("private") && !error.contains("second"));
    }
}

#[test]
fn find_requires_a_single_worktree_tab_and_rejects_competing_controls_before_use() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = compact_request(&dir);
    let id = uuid::Uuid::from_u128(1);
    input["find"] = json!("private");
    input["tab"] = json!(id);
    for key in ["port", "pid", "bootId"] {
        let mut missing = input.clone();
        missing.as_object_mut().unwrap().remove(key);
        assert!(read(&missing).is_err());
    }
    for conflict in [
        json!({"tab":null}),
        json!({"file":id}),
        json!({"archive":id, "tab":null}),
        json!({"bots":true}),
        json!({"thread":id}),
        json!({"palette":true}),
        json!({"rename":true}),
        json!({"models":true}),
        json!({"parameters":true}),
        json!({"projects":true}),
        json!({"project":id}),
        json!({"locations":true}),
        json!({"launch":{"harness":"studio","model":"small"}}),
        json!({"draft":"message"}),
        json!({"attachment":dir.path().join("missing.png")}),
        json!({"opening":true}),
        json!({"lightbox":true}),
        json!({"worked":id}),
        json!({"tools":true}),
        json!({"aboveBottom":1}),
        json!({"tab":null,"file":id,"preview":true}),
        json!({"sidebarDrawer":true}),
        json!({"inspector":true}),
        json!({"info":true}),
    ] {
        let mut bad = input.clone();
        bad.as_object_mut()
            .unwrap()
            .extend(conflict.as_object().unwrap().clone());
        let error = read(&bad).err().unwrap().to_string();
        assert!(
            error.contains("--find-stdin") && !error.contains("private"),
            "{conflict}"
        );
    }
    for (key, value) in [
        ("follow", json!(true)),
        ("tab", json!("terminal")),
        ("findInput", json!(1)),
    ] {
        let mut bad = input.clone();
        bad[key] = value;
        assert!(read(&bad).is_err(), "{key}");
    }
}

#[test]
fn line_sheet_requires_a_single_file_without_conflicting_actions() {
    let dir = tempfile::tempdir().unwrap();
    let id = uuid::Uuid::from_u128(3);
    let mut input = request(&dir);
    input["goToLine"] = json!(true);
    assert!(read(&input).is_err());
    input["file"] = json!(id);
    let file = read(&input).unwrap();
    assert!(file.go_to_line && file.opens_desk_overlay() && !file.wants_find());
    for (flag, value) in [
        ("tab", json!(id)),
        ("preview", json!(true)),
        ("inspector", json!(true)),
        ("find", json!("query")),
        ("rename", json!(true)),
        ("palette", json!(true)),
        ("bots", json!(true)),
        ("sidebarDrawer", json!(true)),
    ] {
        let mut request = input.clone();
        request[flag] = value;
        assert!(read(&request).is_err(), "{flag}");
    }
}
