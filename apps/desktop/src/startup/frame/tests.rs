mod archive;
mod info;
mod palette;
mod rename;

use super::*;
use serde_json::{Value, json};

fn request(dir: &tempfile::TempDir) -> Value {
    json!({
        "port":1375, "pid":27, "bootId":"boot", "sidebar":false, "inspector":false,
        "tools":false, "aboveBottom":0, "dark":false, "width":980, "height":670, "scale":1,
        "output":dir.path().join("frame.png"),
        "dimensions":serde_json::from_str::<Value>(include_str!("../../../dimensions.json")).unwrap()
    })
}

fn read(input: &Value) -> Result<Frame> {
    Frame::read(serde_json::to_vec(input)?.as_slice())
}

fn compact_request(dir: &tempfile::TempDir) -> Value {
    let mut input = request(dir);
    input["sidebar"] = json!(true);
    input["width"] = json!(719);
    input
}

#[test]
fn bots_is_opt_in_with_the_same_compact_and_docked_sidebar_rules() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = request(&dir);
    assert!(!read(&input).unwrap().bots);
    input["bots"] = json!(true);
    let hidden = read(&input).unwrap();
    assert!(hidden.bots && hidden.thread.is_none() && !hidden.sidebar_visible());
    input["sidebar"] = json!(true);
    input["width"] = json!(720);
    assert!(read(&input).unwrap().sidebar_visible());
    input["sidebarDrawer"] = json!(true);
    assert!(read(&input).is_err());
    input["width"] = json!(719);
    assert!(read(&input).unwrap().sidebar_visible());
    input["sidebar"] = json!(false);
    assert!(read(&input).is_err());
    input["sidebar"] = json!(true);
    input["sidebarDrawer"] = json!(false);
    assert!(!read(&input).unwrap().sidebar_visible());
    for invalid in [json!("true"), Value::Null, json!(1)] {
        input["bots"] = invalid;
        assert!(read(&input).is_err());
    }
}

#[test]
fn only_bots_accepts_one_hyphenated_thread_uuid_without_caller_supplied_state() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = request(&dir);
    let id = "7267a7f6-83cf-485b-b134-e5c41b88da77";
    input["thread"] = json!(id.to_ascii_uppercase());
    assert!(read(&input).err().unwrap().to_string().contains("--bots"));

    input["bots"] = json!(true);
    let frame = read(&input).unwrap();
    assert_eq!(frame.thread.unwrap().to_string(), id);
    for invalid in [
        Value::Null,
        json!(false),
        json!([id]),
        json!({"id":id}),
        json!(""),
        json!("unknown"),
        json!(id.replace('-', "")),
        json!(format!("urn:uuid:{id}")),
    ] {
        let mut bad = input.clone();
        bad["thread"] = invalid;
        assert!(read(&bad).is_err());
    }

    let encoded = serde_json::to_string(&input).unwrap();
    let duplicate = format!(r#"{{"thread":"{id}",{}"#, &encoded[1..]);
    assert!(Frame::read(duplicate.as_bytes()).is_err());
    for key in ["threadReader", "botId", "sessionId", "serverId"] {
        let mut bad = input.clone();
        bad[key] = json!(id);
        assert!(read(&bad).is_err(), "{key}");
    }
}

#[test]
fn bot_drafts_accept_text_images_or_both_and_never_target_a_thread() {
    let dir = tempfile::tempdir().unwrap();
    let image = dir.path().join("picture.JPEG");
    std::fs::write(&image, b"selected").unwrap();
    let mut input = compact_request(&dir);
    input["bots"] = json!(true);
    input["sidebarDrawer"] = json!(true);
    let text = "  first\t🌿\r\nsecond\n";
    for (draft, attachment) in [
        (Some(text), None),
        (None, Some(&image)),
        (Some(text), Some(&image)),
    ] {
        let mut request = input.clone();
        if let Some(text) = draft {
            request["draft"] = json!(text);
        }
        if let Some(path) = attachment {
            request["attachment"] = json!(path);
        }
        let frame = read(&request).unwrap();
        assert!(frame.bots && frame.sidebar_visible() && frame.frame_draft().is_some());
        assert_eq!(frame.draft.as_deref(), draft);
        assert_eq!(frame.attachment.as_ref(), attachment);

        request["thread"] = json!(uuid::Uuid::from_u128(1));
        assert!(
            read(&request)
                .err()
                .unwrap()
                .to_string()
                .contains("--thread")
        );
    }

    input["attachment"] = json!(dir.path().join("missing.png"));
    assert!(read(&input).err().unwrap().to_string().contains("PNG"));
    input["thread"] = json!(uuid::Uuid::from_u128(1));
    assert!(read(&input).err().unwrap().to_string().contains("--thread"));
}

#[test]
fn bots_rejects_code_controls_in_direct_renderer_requests() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = request(&dir);
    input["bots"] = json!(true);
    for (key, value) in [
        ("tab", json!(uuid::Uuid::nil())),
        ("file", json!(uuid::Uuid::nil())),
        ("launch", json!({"harness":"studio","model":"small"})),
        ("models", json!(true)),
        ("projects", json!(true)),
        ("opening", json!(true)),
        ("lightbox", json!(true)),
        ("preview", json!(true)),
        ("worked", json!(uuid::Uuid::nil())),
        ("tools", json!(true)),
        ("aboveBottom", json!(1)),
        ("inspector", json!(true)),
    ] {
        let mut conflict = input.clone();
        conflict[key] = value;
        let reason = read(&conflict).err().unwrap().to_string();
        assert!(reason.contains("Bots"), "{key} produced {reason}");
        conflict["thread"] = json!(uuid::Uuid::from_u128(1));
        let reason = read(&conflict).err().unwrap().to_string();
        assert!(
            reason.contains("Bots"),
            "{key} with a thread produced {reason}"
        );
    }
}

#[test]
fn a_bots_frame_is_bound_to_one_read_only_port_process_and_boot() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = request(&dir);
    input["bots"] = json!(true);
    let frame = read(&input).unwrap();
    let preview =
        |port, pid, boot: &str| Client::read_only_worktree(port, pid, boot.to_owned()).unwrap();
    assert!(frame.matches_worktree(&preview(1375, 27, "boot")));
    for other in [
        preview(1376, 27, "boot"),
        preview(1375, 28, "boot"),
        preview(1375, 27, "replacement"),
        Client::worktree(1375, 27, "boot".into()).unwrap(),
    ] {
        assert!(!frame.matches_worktree(&other));
    }
}

#[test]
fn bots_cannot_publish_after_an_event_or_a_revision_rollback() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = request(&dir);
    input["bots"] = json!(true);
    let frame = read(&input).unwrap();
    let pixels = image::RgbaImage::new(980, 670);
    for cursor in [8, 10] {
        assert!(
            frame
                .publish(&pixels, || EventCursor { cursor }.verify(9))
                .is_err()
        );
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
    }
    assert!(serde_json::from_value::<EventCursor>(json!({})).is_err());
    let current: EventCursor = serde_json::from_value(json!({"cursor":9})).unwrap();
    frame.publish(&pixels, || current.verify(9)).unwrap();
    assert!(frame.output.is_file());
}

#[test]
fn compact_frames_keep_the_sidebar_drawer_opt_in_for_new_chat_and_local_tabs() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = compact_request(&dir);
    input["scale"] = json!(2);
    input["dark"] = json!(true);
    assert!(!read(&input).unwrap().sidebar_drawer);

    input["sidebarDrawer"] = json!(true);
    assert!(read(&input).unwrap().sidebar_drawer);
    let mut chat = input.clone();
    chat["draft"] = json!("message");
    for tab in [None, Some(uuid::Uuid::nil())] {
        chat["tab"] = json!(tab);
        let frame = read(&chat).unwrap();
        assert!(frame.sidebar_drawer);
        assert_eq!(frame.tab, tab);
        assert_eq!(frame.draft.as_deref(), Some("message"));
    }

    input["file"] = json!(uuid::Uuid::nil());
    input["preview"] = json!(true);
    let file = read(&input).unwrap();
    assert!(file.sidebar_drawer && file.preview);
    assert_eq!(file.file, Some(uuid::Uuid::nil()));
}

#[test]
fn direct_drawer_requests_reject_docked_widths_hidden_sidebars_and_competing_views() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = compact_request(&dir);
    input["sidebarDrawer"] = json!(true);
    for (key, value) in [
        ("width", json!(720)),
        ("width", json!(1280)),
        ("sidebar", json!(false)),
        ("models", json!(true)),
        ("projects", json!(true)),
        ("sidebarDrawer", json!("true")),
        ("sidebarDrawer", Value::Null),
    ] {
        let mut conflict = input.clone();
        conflict[key] = value;
        assert!(read(&conflict).is_err(), "{key}");
    }

    input["tab"] = json!(uuid::Uuid::nil());
    input["inspector"] = json!(true);
    assert!(read(&input).is_err());
    input["sidebarDrawer"] = json!(false);
    assert_eq!(
        read(&input).unwrap().inspector_tab(),
        Some(InspectorTab::Files)
    );
}

#[test]
fn a_changed_server_cannot_publish_a_frame_or_leave_a_partial_file() {
    let dir = tempfile::tempdir().unwrap();
    let frame = read(&request(&dir)).unwrap();
    let pixels = image::RgbaImage::new(980, 670);
    let result = frame.publish(&pixels, || anyhow::bail!("installation changed"));
    assert_eq!(result.unwrap_err().to_string(), "installation changed");
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
}

#[test]
fn a_verified_frame_round_trips_every_channel_and_cannot_replace_an_existing_file() {
    let dir = tempfile::tempdir().unwrap();
    let frame = read(&request(&dir)).unwrap();
    let pixels = image::RgbaImage::from_fn(980, 670, |x, y| {
        image::Rgba([x as u8, y as u8, 173, (x + y) as u8])
    });
    frame.publish(&pixels, || Ok(())).unwrap();
    let next = image::RgbaImage::new(980, 670);
    assert!(frame.publish(&next, || Ok(())).is_err());
    assert_eq!(image::open(&frame.output).unwrap().into_rgba8(), pixels);
}

#[test]
fn new_chat_pickers_are_opt_in_and_work_with_or_without_a_draft_and_model() {
    let dir = tempfile::tempdir().unwrap();
    let plain = read(&request(&dir)).unwrap();
    assert!(!plain.models && !plain.projects);
    for picker in ["models", "projects"] {
        let mut input = request(&dir);
        input[picker] = json!(true);
        let expected = (picker == "models", picker == "projects");
        let frame = read(&input).unwrap();
        assert_eq!((frame.models, frame.projects), expected);
        assert!(frame.launch.is_none());

        for (key, value) in [
            ("tab", json!(uuid::Uuid::nil())),
            ("file", json!(uuid::Uuid::nil())),
            ("inspector", json!(true)),
            ("preview", json!(true)),
            ("worked", json!(uuid::Uuid::nil())),
            ("tools", json!(true)),
            ("aboveBottom", json!(1)),
            (picker, json!("true")),
            (picker, Value::Null),
        ] {
            let mut conflict = input.clone();
            conflict[key] = value;
            assert!(read(&conflict).is_err(), "{picker} with {key}");
        }

        input["draft"] = json!("message");
        input["launch"] = json!({"harness":"studio","model":"small","effort":"max"});
        let frame = read(&input).unwrap();
        assert_eq!((frame.models, frame.projects), expected);
        let choice = frame.launch.unwrap();
        assert_eq!(choice.model, "small");
        assert_eq!(choice.effort.as_deref(), Some("max"));
        assert_eq!(frame.draft.as_deref(), Some("message"));
    }
}

#[test]
fn project_frames_reject_other_views_and_caller_supplied_picker_state() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = request(&dir);
    input["projects"] = json!(true);
    let encoded = serde_json::to_string(&input).unwrap();
    let duplicate = format!(r#"{{"projects":true,{}"#, &encoded[1..]);
    assert!(Frame::read(duplicate.as_bytes()).is_err());
    for (key, value) in [
        ("archive", json!(uuid::Uuid::nil())),
        ("palette", json!(true)),
        ("models", json!(true)),
        ("projects", json!([])),
        ("projectPicker", json!(1)),
        ("projectId", json!("other")),
    ] {
        let mut conflict = input.clone();
        conflict[key] = value;
        assert!(read(&conflict).is_err(), "{key}");
    }

    input["attachment"] = json!(dir.path().join("missing.png"));
    let reason = read(&input).err().unwrap().to_string();
    assert!(reason.contains("--projects"), "{reason}");
}

#[test]
fn renderer_accepts_complete_new_chat_choices_only_without_a_tab() {
    let dir = tempfile::tempdir().unwrap();
    let mut request = request(&dir);
    assert!(read(&request).unwrap().draft.is_none());
    request["launch"] = json!({"harness":"studio","model":"small"});
    read(&request).unwrap();
    request["launch"]["effort"] = json!("max");
    read(&request).unwrap();
    for tab in ["tab", "file"] {
        let mut conflict = request.clone();
        conflict[tab] = json!(uuid::Uuid::nil());
        assert!(read(&conflict).is_err());
    }
    for choice in [
        json!({"model":"small"}),
        json!({"harness":"studio"}),
        json!({"effort":"max"}),
        json!({"harness":"studio","model":""}),
        json!({"harness":"studio","model":"small","effort":" max"}),
        json!({"harness":"studio","model":"small","setting":"max"}),
    ] {
        request["launch"] = choice;
        assert!(read(&request).is_err());
    }
}

#[test]
fn drafts_are_bounded_after_json_unescaping_for_new_chat_and_open_chats() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = request(&dir);
    let text = "\t🌿\r\n\"".repeat(2048);
    input["draft"] = json!(text);
    input["launch"] = json!({"harness":"studio","model":"small","effort":"max"});
    assert_eq!(read(&input).unwrap().draft.as_ref(), Some(&text));

    input["tab"] = json!(uuid::Uuid::nil());
    assert!(read(&input).is_err());
    input.as_object_mut().unwrap().remove("launch");
    assert_eq!(read(&input).unwrap().draft.as_ref(), Some(&text));
    for invalid in [
        json!(""),
        json!(text + "a"),
        json!("a\0b"),
        json!(42),
        Value::Null,
    ] {
        input["draft"] = invalid;
        assert!(read(&input).is_err());
    }
}

#[test]
fn file_frames_cannot_accept_drafts_even_when_previewing_markdown() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = request(&dir);
    input["file"] = json!(uuid::Uuid::nil());
    for preview in [false, true] {
        input["preview"] = json!(preview);
        read(&input).unwrap();
        let mut conflict = input.clone();
        conflict["draft"] = json!("draft");
        assert!(read(&conflict).is_err());
    }
}

#[test]
fn renderer_rejects_invalid_utf8_and_oversized_streams_without_echoing_input() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = request(&dir);
    input["draft"] = json!("private!");
    let mut bytes = serde_json::to_vec(&input).unwrap();
    let last = bytes.iter().position(|byte| *byte == b'!').unwrap();
    bytes[last] = 0xff;
    let error = Frame::read(bytes.as_slice()).err().unwrap();
    assert!(!format!("{error:#}").contains("private"));

    let mut bytes = serde_json::to_vec(&input).unwrap();
    bytes.resize(MAX_REQUEST_BYTES + 2, b' ');
    let mut stream = bytes.as_slice();
    let error = Frame::read(&mut stream).err().unwrap();
    assert!(!format!("{error:#}").contains("private"));
    assert_eq!(stream.len(), 1);
}

#[test]
fn opening_requires_a_nonblank_new_chat_draft_and_selected_model() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = request(&dir);
    input["opening"] = json!(true);
    input["draft"] = json!("hello");
    assert!(read(&input).is_err());
    input["launch"] = json!({"harness":"studio","model":"small"});
    assert!(read(&input).unwrap().opening);
    for bad in [
        json!({"models":true}),
        json!({"projects":true}),
        json!({"draft":"  \n"}),
        json!({"tab":uuid::Uuid::nil()}),
    ] {
        let mut conflict = input.clone();
        conflict
            .as_object_mut()
            .unwrap()
            .extend(bad.as_object().unwrap().clone());
        assert!(read(&conflict).is_err());
    }
}

#[test]
fn a_local_attachment_can_open_the_real_preview_without_a_text_draft() {
    let dir = tempfile::tempdir().unwrap();
    let image = dir.path().join("sample.PNG");
    let mut input = request(&dir);
    input["attachment"] = json!(image);
    assert!(read(&input).is_err());
    std::fs::write(&image, b"").unwrap();
    assert!(read(&input).is_err());
    std::fs::write(&image, b"selected").unwrap();
    assert_eq!(read(&input).unwrap().attachment.as_ref(), Some(&image));
    input["lightbox"] = json!(true);
    assert!(read(&input).is_err());
    input["opening"] = json!(true);
    input["launch"] = json!({"harness":"studio","model":"small"});
    assert!(read(&input).unwrap().lightbox);

    let mut drawer = input.clone();
    drawer["sidebar"] = json!(true);
    drawer["width"] = json!(540);
    drawer["sidebarDrawer"] = json!(true);
    assert!(read(&drawer).is_err());
    drawer["lightbox"] = json!(false);
    assert!(read(&drawer).unwrap().sidebar_drawer);

    input["attachment"] = Value::Null;
    input["draft"] = json!("text");
    assert!(read(&input).is_err());
}

#[test]
fn frame_polling_only_waits_for_unused_time_while_data_is_pending() {
    let used = Duration::from_millis(10);
    assert_eq!(frame_delay(false, Duration::ZERO), FRAME_STEP);
    assert_eq!(frame_delay(false, used), FRAME_STEP - used);
    assert_eq!(frame_delay(false, FRAME_STEP), Duration::ZERO);
    assert_eq!(frame_delay(false, FRAME_STEP * 2), Duration::ZERO);
    assert_eq!(frame_delay(true, Duration::ZERO), Duration::ZERO);
    assert_eq!(frame_delay(true, used), Duration::ZERO);
}
