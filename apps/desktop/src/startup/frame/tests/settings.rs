use super::*;
use desktop_settings::{SettingsPane, SettingsTab};
use gpui::{NoopTextSystem, point};

fn offline(dir: &tempfile::TempDir) -> Value {
    let mut input = request(dir);
    input["settings"] = json!(true);
    input["port"] = json!(0);
    input["pid"] = json!(0);
    input["bootId"] = json!("");
    input
}

#[test]
fn a_settings_rollover_paints_at_the_logical_point_without_switching_sections() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let mut input = offline(&dir);
    input["scale"] = json!(2);
    input["hover"] = json!({"x":109,"y":84});
    let spec = read(&input)?;
    let mut app = HeadlessAppContext::with_asset_source(
        Arc::new(NoopTextSystem),
        Arc::new(gpui_kit_assets::AllAssets),
    );
    app.update(|cx| {
        gpui_component::init(cx);
        cx.set_global(spec.dimensions);
    });
    let handle = app.open_window(size(px(980.), px(670.)), |window, cx| {
        let pane = cx.new(|cx| SettingsPane::disconnected(window, cx));
        cx.new(|cx| Root::new(pane, window, cx))
    })?;
    spec.prepare_window(&mut app, handle)?;
    window::settle_paints(&mut app, handle)?;

    let target = point(px(109.), px(84.));
    let backgrounds = |window: &gpui::Window| {
        window
            .painted_quads()
            .into_iter()
            .filter(|quad| quad.bounds.contains(&target.scale(2.)))
            .map(|quad| quad.background)
            .collect::<Vec<_>>()
    };
    let before = app.update_window(handle.into(), |_, window, _| {
        assert!(window.is_window_active());
        assert_eq!(window.mouse_position(), point(px(-1.), px(-1.)));
        backgrounds(window)
    })?;
    spec.apply_hover(&mut app, handle)?;
    app.update_window(handle.into(), |_, window, cx| {
        assert_eq!(window.mouse_position(), target);
        assert_ne!(backgrounds(window), before);
        let pane = Root::read(window, cx)
            .view()
            .clone()
            .downcast::<SettingsPane>()
            .ok()
            .unwrap();
        assert_eq!(pane.read(cx).current_tab(), SettingsTab::General);
    })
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
