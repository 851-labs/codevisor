use super::*;

#[test]
fn a_changed_server_cannot_publish_a_frame_or_leave_a_partial_file() {
    let dir = tempfile::tempdir().unwrap();
    let frame = read(&request(&dir)).unwrap();
    let pixels = image::RgbaImage::new(980, 670);
    let result = frame
        .stage(&pixels)
        .unwrap()
        .publish(|| anyhow::bail!("installation changed"));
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
    frame.stage(&pixels).unwrap().publish(|| Ok(())).unwrap();
    let next = image::RgbaImage::new(980, 670);
    assert!(frame.stage(&next).unwrap().publish(|| Ok(())).is_err());
    assert_eq!(image::open(&frame.output).unwrap().into_rgba8(), pixels);
}

fn view(dir: &tempfile::TempDir, width: usize, height: usize, scale: usize, dark: bool) -> Value {
    let theme = if dark { "dark" } else { "light" };
    let name = format!("frame-{width}x{height}-{scale}x-{theme}.png");
    json!({
        "width":width, "height":height, "scale":scale, "dark":dark,
        "output":dir.path().join(name)
    })
}

#[test]
fn bots_prepare_the_portrait_before_rendering_wide_variants_only_if_a_header_needs_it() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = request(&dir);
    input["bots"] = json!(true);
    assert!(read(&input).unwrap().needs_bot_portrait());
    input["sidebar"] = json!(true);
    input["variants"] = json!([view(&dir, 1280, 820, 2, true)]);
    assert!(!read(&input).unwrap().needs_bot_portrait());
    input["variants"] = json!([
        view(&dir, 1280, 820, 2, true),
        view(&dir, 480, 600, 1, true),
    ]);
    let spec = read(&input).unwrap();
    assert!(spec.sidebar_visible());
    assert!(spec.needs_bot_portrait());
}

#[test]
fn variants_describe_only_the_display_and_share_the_initial_request() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = request(&dir);
    input["draft"] = json!("first line\n  second line");
    input["projects"] = json!(true);
    input["variants"] = json!([
        view(&dir, 420, 320, 1, true),
        view(&dir, 980, 670, 2, false),
        view(&dir, 980, 670, 1, true)
    ]);
    let spec = read(&input).unwrap();
    assert_eq!(spec.variants.len(), 3);
    assert_eq!(spec.output, dir.path().join("frame.png"));
    assert_eq!(
        (spec.width, spec.height, spec.scale, spec.dark),
        (980, 670, 1, false)
    );
    for key in [
        "port",
        "pid",
        "tab",
        "file",
        "draft",
        "sidebar",
        "launch",
        "projects",
        "palette",
        "variants",
        "toolResult",
        "hover",
    ] {
        let mut other = input.clone();
        other["variants"][1][key] = Value::Null;
        assert!(read(&other).is_err(), "{key}");
    }
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
}

#[test]
fn hover_must_fit_the_logical_bounds_of_every_display() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = request(&dir);
    input["scale"] = json!(2);
    assert!(read(&input).unwrap().hover.is_none());
    input["hover"] = json!({"x":979,"y":669});
    assert!(read(&input).unwrap().hover.is_some());
    for (x, y) in [(980, 0), (0, 670)] {
        input["hover"] = json!({"x":x,"y":y});
        let message = read(&input).err().unwrap().to_string();
        assert!(message.contains("--hover") && message.contains("980x670"));
    }

    input["variants"] = json!([
        view(&dir, 720, 400, 1, true),
        view(&dir, 420, 600, 2, false)
    ]);
    for (x, y) in [(0, 0), (419, 399)] {
        input["hover"] = json!({"x":x,"y":y});
        assert!(read(&input).unwrap().hover.is_some());
    }
    for (x, y, size) in [(420, 0, "420x600"), (0, 400, "720x400")] {
        input["hover"] = json!({"x":x,"y":y});
        let message = read(&input).err().unwrap().to_string();
        assert!(message.contains("--hover") && message.contains(size));
    }
}

#[test]
fn hover_requires_one_object_with_exactly_two_unsigned_integers() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = request(&dir);
    for invalid in [
        Value::Null,
        json!(false),
        json!("private"),
        json!([1, 2]),
        json!({"x":1}),
        json!({"y":2}),
        json!({"x":1,"y":2,"button":0}),
        json!({"x":"1","y":2}),
        json!({"x":1,"y":null}),
        json!({"x":-1,"y":2}),
        json!({"x":1,"y":2.0}),
        json!({"x":0.5,"y":2}),
        json!({"x":1,"y":65536}),
    ] {
        input["hover"] = invalid;
        let error = read(&input).err().unwrap();
        assert!(!format!("{error:#}").contains("private"));
    }
    let base = request(&dir).to_string();
    for fields in [
        r#""hover":{"x":1,"y":2},"hover":{"x":1,"y":2}"#,
        r#""hover":{"x":1,"x":2,"y":2}"#,
        r#""hover":{"x":1,"y":-0}"#,
        r#""hover":{"x":1e0,"y":2}"#,
    ] {
        let bytes = format!("{{{fields},{}", &base[1..]);
        assert!(Frame::read(bytes.as_bytes()).is_err(), "{fields}");
    }
}

#[test]
fn tool_results_require_one_bounded_position_in_the_base_chat_request() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = request(&dir);
    input["tab"] = json!(uuid::Uuid::from_u128(1));
    input["worked"] = json!(uuid::Uuid::from_u128(2));
    input["tools"] = json!(true);
    input["aboveBottom"] = json!(140);
    input["variants"] = json!([view(&dir, 420, 320, 1, true)]);
    assert!(read(&input).unwrap().tool_result.is_none());
    for position in [1, 64] {
        input["toolResult"] = json!(position);
        let frame = read(&input).unwrap();
        assert!(frame.tool_result.is_some());
        assert_eq!(frame.above_bottom, 140);
    }

    for (key, value) in [
        ("tools", json!(false)),
        ("worked", Value::Null),
        ("tab", Value::Null),
        ("toolResult", Value::Null),
        ("toolResult", json!(0)),
        ("toolResult", json!(65)),
        ("toolResult", json!(-1)),
        ("toolResult", json!(1.5)),
        ("toolResult", json!("private")),
        ("toolResult", json!(true)),
    ] {
        let mut bad = input.clone();
        bad[key] = value;
        let error = read(&bad).err().unwrap();
        assert!(!format!("{error:#}").contains("private"));
    }
    let encoded = serde_json::to_string(&input).unwrap();
    let duplicate = format!(r#"{{"toolResult":1,{}"#, &encoded[1..]);
    assert!(Frame::read(duplicate.as_bytes()).is_err());
}

#[test]
fn variants_have_the_same_geometry_limits_as_individual_frames() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = request(&dir);
    for invalid in [
        view(&dir, 419, 320, 1, false),
        view(&dir, 420, 319, 1, false),
        view(&dir, 2561, 320, 1, false),
        view(&dir, 420, 1601, 1, false),
        view(&dir, 420, 320, 0, false),
        view(&dir, 420, 320, 3, false),
        view(&dir, 980, 670, 1, false),
    ] {
        input["variants"] = json!([invalid]);
        assert!(read(&input).is_err());
    }
    let valid = view(&dir, 2560, 1600, 2, true);
    input["variants"] = json!([valid]);
    assert!(read(&input).is_ok());
    input["variants"] = json!([valid, valid]);
    assert!(read(&input).is_err());

    let mut narrow = compact_request(&dir);
    narrow["sidebarDrawer"] = json!(true);
    narrow["variants"] = json!([view(&dir, 719, 670, 2, false)]);
    assert!(read(&narrow).is_ok());
    narrow["variants"] = json!([view(&dir, 720, 670, 2, false)]);
    assert!(read(&narrow).is_err());
}

#[test]
fn count_and_pixel_limits_include_the_first_image_and_both_scale_dimensions() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = request(&dir);
    let views = (0..8)
        .map(|n| view(&dir, 420 + n, 320, 1, false))
        .collect::<Vec<_>>();
    input["variants"] = json!(&views[..7]);
    assert!(read(&input).is_ok());
    input["variants"] = json!(views);
    assert!(read(&input).is_err());

    let large = (0..4)
        .map(|n| view(&dir, 2560 - n, 1600, 2, false))
        .collect::<Vec<_>>();
    input["variants"] = json!(large);
    assert!(read(&input).is_ok());
    input["scale"] = json!(2);
    assert!(read(&input).is_err());
}

#[test]
fn every_variant_must_use_the_new_computed_sibling_before_rendering() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = request(&dir);
    let valid = view(&dir, 420, 320, 2, true);
    for path in [
        "frame.png",
        "other.png",
        "frame-420x320-2x-light.png",
        "frame-420x320-2x-dark.jpg",
        "folder/../frame-420x320-2x-dark.png",
    ] {
        input["variants"] = json!([valid]);
        input["variants"][0]["output"] = json!(dir.path().join(path));
        assert!(read(&input).is_err(), "{path}");
    }
    input["variants"] = json!([view(&dir, 420, 320, 1, true), valid]);
    let existing = dir.path().join("frame-420x320-2x-dark.png");
    std::fs::write(&existing, b"keep").unwrap();
    assert!(read(&input).is_err());
    assert_eq!(std::fs::read(existing).unwrap(), b"keep");
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
}

#[cfg(unix)]
#[test]
fn dangling_variant_links_are_occupied_names() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = request(&dir);
    input["variants"] = json!([view(&dir, 420, 320, 2, true)]);
    let output = dir.path().join("frame-420x320-2x-dark.png");
    std::os::unix::fs::symlink("missing", &output).unwrap();
    assert!(read(&input).is_err());
    assert_eq!(
        std::fs::read_link(output).unwrap(),
        PathBuf::from("missing")
    );
}

#[test]
fn dropping_a_batch_after_a_later_capture_failure_removes_staged_files() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = request(&dir);
    input["variants"] = json!([view(&dir, 420, 320, 2, true)]);
    let frame = read(&input).unwrap();
    let pixels = image::RgbaImage::new(980, 670);
    let first = frame.stage(&pixels).unwrap();
    assert!(!frame.output.exists());
    assert!(frame.stage(&image::RgbaImage::new(420, 320)).is_err());
    drop(first);
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
}
