use super::*;

fn offline(dir: &tempfile::TempDir) -> Value {
    let mut input = request(dir);
    input["settings"] = json!(true);
    input["port"] = json!(0);
    input["pid"] = json!(0);
    input["bootId"] = json!("");
    input
}

#[test]
fn only_offline_settings_can_choose_a_known_section() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = offline(&dir);
    for name in ["general", "shortcuts"] {
        input["section"] = json!(name);
        assert!(read(&input).is_ok());
    }
    input["section"] = json!("other");
    assert!(read(&input).is_err());
    let mut worktree = request(&dir);
    worktree["section"] = json!("shortcuts");
    assert!(read(&worktree).is_err());
}

#[test]
fn settings_accepts_only_offline_displays() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = offline(&dir);
    assert!(read(&input).unwrap().settings);
    for (field, value) in [
        ("port", json!(2345)),
        ("pid", json!(210)),
        ("bootId", json!("boot")),
        ("tab", json!(uuid::Uuid::new_v4())),
        ("file", json!(uuid::Uuid::new_v4())),
        ("splitWith", json!(uuid::Uuid::from_u128(2))),
        ("floatWith", json!(uuid::Uuid::from_u128(2))),
        ("newTab", json!("tab")),
        ("sideChat", json!("tab")),
        ("archive", json!(uuid::Uuid::new_v4())),
        ("project", json!(uuid::Uuid::new_v4())),
        ("aboveBottom", json!(1)),
        ("toolResult", json!(1)),
        ("draft", json!("draft")),
        ("find", json!("search")),
        ("attachment", json!("/missing/file.png")),
    ] {
        let mut bad = input.clone();
        bad[field] = value;
        assert!(read(&bad).is_err(), "{field}");
    }
    for flag in [
        "models",
        "parameters",
        "locations",
        "projects",
        "opening",
        "lightbox",
        "preview",
        "bots",
        "tools",
        "palette",
        "rename",
        "sidebar",
        "sidebarDrawer",
        "inspector",
        "info",
    ] {
        input[flag] = json!(true);
        assert!(read(&input).is_err(), "{flag}");
        input[flag] = json!(false);
    }
}

#[test]
fn the_settings_minimum_applies_to_every_variant_in_points() {
    let dir = tempfile::tempdir().unwrap();
    let mut input = offline(&dir);
    input["scale"] = json!(2);
    for (width, height, valid) in [(780, 560, true), (779, 560, false), (780, 559, false)] {
        input["width"] = json!(width);
        input["height"] = json!(height);
        assert_eq!(read(&input).is_ok(), valid);
        let mut other = offline(&dir);
        other["variants"] = json!([{
            "width":width,"height":height,"scale":2,"dark":true,
            "output":dir.path().join(format!("frame-{width}x{height}-2x-dark.png"))
        }]);
        assert_eq!(read(&other).is_ok(), valid);
    }
}
