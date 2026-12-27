use super::*;
use crate::grouped::tests::fixed;
use Platform::{Linux, Mac, Windows};

#[test]
fn keycap_stroke_does_not_expand_the_padded_label() {
    let mut cap = keycap("⇧⌘A".into(), gpui::black());
    let style = cap.style();
    let vertical = fixed(style.padding.top)
        + fixed(style.padding.bottom)
        + fixed(style.border_widths.top)
        + fixed(style.border_widths.bottom);
    assert_eq!(fixed(style.text.line_height) + vertical, px(19.));
    assert_eq!(fixed(style.text.font_size), px(12.));
    assert_eq!(
        fixed(style.padding.left) + fixed(style.border_widths.left),
        px(6.)
    );
    assert_eq!(
        fixed(style.padding.right) + fixed(style.border_widths.right),
        px(6.)
    );
    assert_eq!(fixed(style.corner_radii.top_left), px(5.));
}

#[test]
fn linux_page_keys_are_searchable_by_name_or_keycap() {
    let mac = catalog(Mac);
    let windows = catalog(Windows);
    let linux = catalog(Linux);
    for (query, title) in [
        ("ctrl-alt-page up", "Previous Workspace"),
        ("ctrl+alt+pgdn", "Next Workspace"),
        ("ctrl-shift-pageup", "Switch to Bots"),
        ("Control Shift Page Down", "Switch to Code"),
    ] {
        assert_eq!(matches(&linux, query), [title], "{query}");
        assert!(matches(&mac, query).is_empty(), "{query}");
        assert!(matches(&windows, query).is_empty(), "{query}");
    }
}

fn matches(groups: &[Section], query: &str) -> Vec<&'static str> {
    let query = search_text(query);
    groups
        .iter()
        .flat_map(|group| group.matching(&query))
        .map(|item| item.title)
        .collect()
}

#[test]
fn search_keeps_plus_and_minus_keys_distinct_from_separators() {
    let mac = catalog(Mac);
    let pc = catalog(Windows);
    for (groups, zoom_in, zoom_out) in [(&mac, "⌘+", "⌘-"), (&pc, "Ctrl++", "Ctrl+-")] {
        assert_eq!(matches(groups, zoom_in), ["Zoom In"]);
        assert_eq!(matches(groups, zoom_out), ["Zoom Out"]);
    }
}

#[test]
fn search_finds_context_categories_and_written_out_chords() {
    let mac = catalog(Mac);
    assert_eq!(matches(&mac, "  Cmd-Shift-D "), ["Split Down"]);
    assert_eq!(matches(&mac, "OPTION RETURN"), ["Insert Line Break"]);
    assert_eq!(matches(&mac, "selected bot"), ["Archive Workspace"]);
    assert_eq!(
        matches(&mac, "Add to Chat button"),
        ["Add Selection to Chat"]
    );
    assert!(matches(&mac, "Tabs & Splits").contains(&"Select Tab 1–9"));
    let pc = catalog(Windows);
    assert_eq!(matches(&pc, "ctrl-alt-up"), ["Previous Workspace"]);
    assert!(matches(&pc, "cmd-shift-d").is_empty());
    assert_eq!(
        matches(&pc, "ctrl-l"),
        ["Open Location", "Add Selection to Chat"]
    );
    assert_eq!(matches(&mac, "Cmd-Shift-G"), ["Find Previous"]);
}

#[test]
fn question_picker_separates_option_movement_from_page_navigation() {
    let groups = catalog(Mac);
    for (title, arrows, spoken) in [
        ("Move Between Options", "↑ ↓", "Up Arrow or Down Arrow"),
        ("Move Between Pages", "← →", "Left Arrow or Right Arrow"),
    ] {
        let item = shortcut(&groups, title);
        assert_eq!(item.keys.as_ref(), arrows);
        assert_eq!(item.description.as_ref(), spoken);
        assert_eq!(matches(&groups, arrows), [title]);
    }
}

#[test]
fn alternate_close_and_browser_reload_bindings_are_searchable_only_on_pc() {
    let mac = catalog(Mac);
    let windows = catalog(Windows);
    let linux = catalog(Linux);
    for (query, title) in [
        ("Ctrl+Shift+W", "Close Split"),
        ("Shift-F5", "Reload Page Ignoring Cache"),
        ("Ctrl F5", "Reload Page Ignoring Cache"),
    ] {
        assert!(matches(&mac, query).is_empty(), "{query}");
        for pc in [&windows, &linux] {
            assert_eq!(matches(pc, query), [title], "{query}");
        }
    }
}

#[test]
fn terminal_palette_shortcuts_are_searchable_by_platform() {
    for (platform, primary, alternate, unsupported) in [
        (Mac, "cmd-k", "cmd-shift-k", "cmd-shift-p"),
        (Windows, "ctrl-k", "ctrl-shift-p", "ctrl-shift-k"),
        (Linux, "ctrl-k", "ctrl-shift-p", "ctrl-shift-k"),
    ] {
        let groups = catalog(platform);
        for query in [primary, alternate, "terminal"] {
            assert!(
                matches(&groups, query).contains(&"Command Palette…"),
                "{query}"
            );
        }
        assert!(!matches(&groups, unsupported).contains(&"Command Palette…"));
    }
}

#[test]
fn desktop_bindings_use_native_modifier_order_and_include_find_and_settings() {
    let mac = catalog(Mac);
    let windows = catalog(Windows);
    let linux = catalog(Linux);
    for (title, apple, other) in [
        ("Split Down", "⇧⌘D", "Ctrl+Shift+D"),
        ("Close Split", "⌘W", "Ctrl+W / Ctrl+Shift+W"),
        ("Settings…", "⌘,", "Ctrl+,"),
        ("Find…", "⌘F", "Ctrl+F"),
        ("Command Palette…", "⌘K / ⇧⌘K", "Ctrl+K / Ctrl+Shift+P"),
    ] {
        for (groups, keys) in [(&mac, apple), (&windows, other), (&linux, other)] {
            assert_eq!(shortcut(groups, title).keys.as_ref(), keys, "{title}");
        }
    }
    for (groups, keys) in [
        (&mac, "⌥⌘↑"),
        (&windows, "Ctrl+Alt+↑"),
        (&linux, "Ctrl+Alt+↑ / Ctrl+Alt+PgUp"),
    ] {
        assert_eq!(shortcut(groups, "Previous Workspace").keys.as_ref(), keys);
    }
}

fn shortcut<'a>(groups: &'a [Section], title: &str) -> &'a Shortcut {
    groups
        .iter()
        .flat_map(|group| &group.items)
        .find(|item| item.title == title)
        .unwrap_or_else(|| panic!("Missing shortcut for {title}"))
}
