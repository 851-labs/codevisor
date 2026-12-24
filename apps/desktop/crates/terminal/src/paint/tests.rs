use super::*;
use crate::{
    screen::{Local, Screen},
    tests::viewport,
};

#[test]
fn missing_configured_fonts_fall_through_in_order_and_keep_the_default_cascade() {
    let mut face = font("Default Mono");
    face.fallbacks = Some(FontFallbacks::from_fonts(vec!["Symbols".into()]));
    let default = TerminalFont {
        face,
        metrics: Default::default(),
    };
    let families = ["Missing", "Mono", "Other", "Mono", "Default Mono"].map(String::from);
    let chosen = default
        .configured_face(&families, |candidate| {
            candidate.family.as_str() != "Missing"
        })
        .unwrap();
    assert_eq!(chosen.family.as_str(), "Mono");
    assert_eq!(
        chosen.fallbacks.unwrap().fallback_list(),
        ["Other", "Default Mono", "Symbols"]
    );
    assert!(default.configured_face(&families, |_| false).is_none());
}

#[test]
fn the_grid_insets_all_four_edges_and_snaps_zoom_to_physical_pixels() {
    let bounds = Bounds::new(point(px(7.), px(13.)), size(px(568.), px(380.)));
    let metrics = size(px(7.02), px(15.5));
    let grid = Geometry::fit(bounds, metrics, FONT_SIZE, 2.);
    assert_eq!(grid.rect(0, 0, 1).origin, point(px(9.), px(15.)));
    assert_eq!(
        grid.viewport(viewport().theme).unwrap().size,
        Size { cols: 80, rows: 24 }
    );
    let zoomed = Geometry::fit(bounds, metrics, FONT_SIZE + 1., 2.);
    assert_eq!(zoomed.rect(0, 0, 1).size, size(px(7.5), px(17.)));
    assert_eq!(
        zoomed.viewport(viewport().theme).unwrap().size,
        Size { cols: 75, rows: 22 }
    );
}

#[test]
fn selection_inverts_terminal_defaults_even_for_colored_cells_and_osc_theme_changes() {
    let mut terminal = Screen::new(viewport());
    terminal.write(
        b"\x1b]10;#fedcba\x07\x1b]11;#012345\x07\x1b[31;44mred",
        false,
        false,
    );
    terminal.local(Local::SelectAll);
    let snapshot = terminal.snapshot();
    let palette = Palette::new(viewport().theme, &snapshot.colors);
    let grid = Grid {
        screen: &snapshot,
        geometry: Geometry::default(),
        ime: &Composition::default(),
        cursor: CursorShape::Hidden,
        hover: None,
    };
    let style = grid.style(&snapshot.cells[0], 0, 0, &palette);
    assert_eq!(style.foreground, Hsla::from(gpui::rgb(0x012345)));
    assert_eq!(style.background, Hsla::from(gpui::rgb(0xfedcba)));
}

#[test]
fn faint_text_and_link_hover_keep_the_backdrop_and_cursor_uses_cell_colors() {
    let mut terminal = Screen::new(viewport());
    terminal.write(b"\x1b[2mA\x1b[0;31;44mB\x08", false, false);
    let snapshot = terminal.snapshot();
    let palette = Palette::new(viewport().theme, &snapshot.colors);
    let grid = Grid {
        screen: &snapshot,
        geometry: Geometry::default(),
        ime: &Composition::default(),
        cursor: CursorShape::Block,
        hover: Some(0..1),
    };
    let style = grid.style(&snapshot.cells[0], 0, 0, &palette);
    assert_eq!(
        style.foreground,
        palette.background().blend(gpui::white().opacity(0.5))
    );
    assert!(style.flags.contains(Flags::UNDERLINE));
    assert_eq!(style.background, palette.background());
    let cursor = grid.style(&snapshot.cells[1], 0, 1, &palette);
    assert_eq!(cursor.foreground, palette.get(Color::Indexed(4)));
    assert_eq!(cursor.background, palette.get(Color::Indexed(1)));
}
