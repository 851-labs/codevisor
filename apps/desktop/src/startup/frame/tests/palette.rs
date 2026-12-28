use super::*;

#[test]
fn the_palette_is_opt_in_over_new_chat_local_tabs_and_bots() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = request(&dir);
    assert!(!read(&input).unwrap().palette);
    let id = uuid::Uuid::from_u128(1);
    input["palette"] = json!(true);
    for (tab, file, bots) in [
        (None, None, false),
        (Some(id), None, false),
        (None, Some(id), false),
        (None, None, true),
    ] {
        input["tab"] = json!(tab);
        input["file"] = json!(file);
        input["bots"] = json!(bots);
        let frame = read(&input).unwrap();
        assert!(frame.palette);
        assert_eq!((frame.tab, frame.file, frame.bots), (tab, file, bots));
    }
}

#[test]
fn palette_queries_require_an_explicit_palette_and_one_valid_utf8_string() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = request(&dir);
    let query = format!("  {}  ", "🌿".repeat(63));
    input["paletteQuery"] = json!(query);
    assert!(read(&input).is_err());
    input["palette"] = json!(true);
    assert_eq!(read(&input).unwrap().palette_query.as_ref(), Some(&query));

    let encoded = input.to_string();
    let duplicate = format!(r#"{{"paletteQuery":"second",{}"#, &encoded[1..]);
    assert!(Frame::read(duplicate.as_bytes()).is_err());
    for invalid in [
        Value::Null,
        json!(false),
        json!(["Settings"]),
        json!(""),
        json!(" \u{a0}\u{feff}"),
        json!(format!("{query}x")),
    ] {
        input["paletteQuery"] = invalid;
        assert!(read(&input).is_err());
    }
    for c in [
        '\0', '\t', '\n', '\r', '\u{7f}', '\u{80}', '\u{9f}', '\u{2028}', '\u{2029}',
    ] {
        input["paletteQuery"] = json!(format!("a{c}b"));
        assert!(read(&input).is_err());
    }
}

#[test]
fn palette_model_choices_are_exclusive_to_new_chat_without_a_chooser_or_draft() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = request(&dir);
    input["palette"] = json!(true);
    input["launch"] = json!({"harness":"studio","model":"lab/Spark-1.3"});
    let frame = read(&input).unwrap();
    assert!(frame.palette && !frame.models && !frame.has_draft());
    let choice = frame.launch.unwrap();
    assert_eq!(choice.harness, "studio");
    assert_eq!(choice.model, "lab/Spark-1.3");
    assert_eq!(choice.effort, None);

    input["launch"]["effort"] = json!("max");
    let choice = read(&input).unwrap().launch.unwrap();
    assert_eq!(choice.effort.as_deref(), Some("max"));
    for (key, value, reason) in [
        ("bots", json!(true), "Bots"),
        ("tab", json!(uuid::Uuid::nil()), "New Chat"),
        ("file", json!(uuid::Uuid::nil()), "New Chat"),
        ("models", json!(true), "--palette"),
        ("draft", json!("hello"), "--palette"),
    ] {
        let mut conflict = input.clone();
        conflict[key] = value;
        let error = read(&conflict).err().unwrap();
        assert!(error.to_string().contains(reason), "{key}: {error}");
    }
}

#[test]
fn direct_palette_requests_reject_conflicting_flows_before_preparing_content() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = compact_request(&dir);
    input["palette"] = json!(true);
    let id = uuid::Uuid::from_u128(1);
    for conflict in [
        json!({"bots":true,"thread":id}),
        json!({"sidebarDrawer":true}),
        json!({"bots":true,"info":true}),
        json!({"tab":id,"inspector":true}),
        json!({"draft":"hello"}),
        json!({"attachment":dir.path().join("missing.png")}),
        json!({"models":true}),
        json!({"file":id,"preview":true}),
        json!({"lightbox":true}),
        json!({"opening":true}),
        json!({"tab":id,"worked":id}),
        json!({"tools":true}),
        json!({"tab":id,"aboveBottom":1}),
    ] {
        let mut bad = input.clone();
        bad.as_object_mut()
            .unwrap()
            .extend(conflict.as_object().unwrap().clone());
        let error = read(&bad).err().unwrap();
        assert!(
            error.to_string().contains("--palette"),
            "{conflict}: {error}"
        );
    }
}

#[test]
fn palette_requests_cannot_inject_picker_state_or_layout() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = request(&dir);
    input["palette"] = json!(true);
    for (key, value) in [
        ("palette", Value::Null),
        ("palette", json!("true")),
        ("palette", json!({"command":"Archive"})),
        ("picker", json!(1)),
        ("layout", json!("custom.json")),
    ] {
        let mut bad = input.clone();
        bad[key] = value;
        assert!(read(&bad).is_err(), "{key}");
    }
}
