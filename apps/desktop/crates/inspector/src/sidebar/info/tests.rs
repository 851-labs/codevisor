use super::{checkout_size, layout, machine_symbol};
use crate::sidebar::view::{CARD_INSET, divided_rows};
use gpui::{
    AbsoluteLength, AlignItems, Bounds, DefiniteLength, Div, FontWeight, IntoElement,
    JustifyContent, Length, Pixels, Styled, black, point, px, rgb, size,
};

fn fixed(length: Option<impl Into<Length>>) -> Pixels {
    match length.map(Into::into) {
        Some(Length::Definite(DefiniteLength::Absolute(AbsoluteLength::Pixels(value)))) => value,
        None => px(0.),
        other => panic!("Expected a fixed point dimension, got {other:?}"),
    }
}

fn frames(count: usize, left: Pixels, top: Pixels, width: Pixels) -> Vec<Bounds<Pixels>> {
    let rows = (0..count).map(|_| layout::detail_row().into_any_element());
    let mut y = top;
    divided_rows(rows, layout::colors(black()).divider)
        .map(|mut element| {
            let style = element.downcast_mut::<Div>().unwrap().style();
            let x = left + fixed(style.margin.left);
            let right = left + width - fixed(style.margin.right);
            let height = fixed(style.size.height);
            let bounds = Bounds::new(point(x, y), size(right - x, height));
            y += height;
            bounds
        })
        .collect()
}

#[test]
fn swift_details_card_in_the_260_point_inspector() {
    let panel_left = px(1020.);
    let header_top = px(95.) + CARD_INSET;
    let mut header = layout::header(true);
    let title = header.style();
    assert_eq!(panel_left + fixed(title.padding.left), px(1040.));
    assert_eq!(fixed(title.size.height), px(14.));
    assert_eq!(fixed(title.text.font_size), px(11.));
    assert_eq!(title.text.font_weight, Some(FontWeight::SEMIBOLD));

    let top = header_top + fixed(title.size.height) + fixed(layout::section().style().gap.height);
    let mut body = layout::body([], layout::colors(black()));
    let inset = &body.style().margin;
    let left = panel_left + fixed(inset.left);
    let width = px(260.) - fixed(inset.left) - fixed(inset.right);
    let items = frames(3, left, top, width);
    let rect = |x, y, w, h| Bounds::new(point(px(x), px(y)), size(px(w), px(h)));
    assert_eq!(
        items,
        [
            rect(1030., 125., 240., 36.),
            rect(1040., 161., 220., 1.),
            rect(1030., 162., 240., 36.),
            rect(1040., 198., 220., 1.),
            rect(1030., 199., 240., 36.),
        ]
    );
    let card = Bounds::from_corners(items[0].origin, items[4].bottom_right());
    assert_eq!(card, rect(1030., 125., 240., 110.));

    let mut row = layout::detail_row();
    let mut glyph = layout::glyph(machine_symbol(None), black());
    let slot = fixed(glyph.style().size.width);
    let icon_left = left + fixed(row.style().padding.left);
    assert_eq!(row.style().align_items, Some(AlignItems::Center));
    assert_eq!(glyph.style().justify_content, Some(JustifyContent::Center));
    for (index, y) in [(0, 143.), (2, 180.), (4, 217.)] {
        let center = point(icon_left + slot / 2., items[index].center().y);
        assert_eq!(center, point(px(1050.), px(y)));
    }
    assert_eq!(icon_left + slot + fixed(row.style().gap.width), px(1070.));
    assert_eq!(fixed(row.style().text.font_size), px(13.));
    assert_eq!(fixed(row.style().text.line_height), px(16.));
    assert_eq!(row.style().text.font_weight, Some(FontWeight::NORMAL));
}

#[test]
fn swift_card_tints_layer_over_the_light_inspector() {
    let colors = layout::colors(black());
    let background = rgb(0xecedee).blend(colors.background.to_rgb());
    let divider = background.blend(colors.divider.to_rgb());
    assert_eq!(u32::from(background), 0xe5e6e7ff);
    assert_eq!(u32::from(divider), 0xdbdcddff);
}

#[test]
fn checkout_size_uses_decimal_file_units_and_adaptive_precision() {
    for (bytes, expected) in [
        (1, "1 byte"),
        (999, "999 bytes"),
        (1_000, "1 kB"),
        (16_384, "16 kB"),
        (1_000_000, "1 MB"),
        (1_549_000, "1.5 MB"),
        (1_234_000_000, "1.23 GB"),
    ] {
        assert_eq!(checkout_size(bytes), expected, "{bytes} bytes");
    }
}

#[test]
fn another_checkout_keeps_real_workspace_changes_but_does_not_show_a_zero_count_review() {
    use crate::sidebar::data::Changes;
    let mut changes = Changes::default();
    assert!(super::show_changes(false, true, &changes));
    assert!(!super::show_changes(false, false, &changes));
    assert!(!super::show_changes(true, true, &changes));
    changes.truncated = true;
    assert!(super::show_changes(true, true, &changes));
    let files = serde_json::json!({
        "files": [{"path":"notes.md","added":1,"removed":0}],
        "truncated": false
    });
    let changes: Changes = serde_json::from_value(files).unwrap();
    assert!(super::show_changes(true, true, &changes));
    assert!(super::show_changes(true, false, &changes));
}
