use super::*;
use crate::navigation::geometry_tests::fixed;
use gpui::{Bounds, Overflow, Pixels, point, size};

fn frames(voice: bool) -> Vec<(SettingsTab, Bounds<Pixels>)> {
    let theme = Theme::default();
    let mut sidebar = panel(&theme);
    let panel = sidebar.style();
    let mut rows = list();
    let list = rows.style();
    assert_ne!(panel.overflow.y, Some(Overflow::Scroll));
    assert_eq!(list.overflow.y, Some(Overflow::Scroll));

    let x = fixed(panel.border_widths.left) + fixed(list.padding.left);
    let right = fixed(panel.border_widths.right) + fixed(list.padding.right);
    let width = fixed(panel.size.width) - x - right;
    let top = sidebar_header().map_or(px(0.), |mut bar| fixed(bar.style().size.height));
    let mut y = top + fixed(list.padding.top);
    let row_gap = fixed(group().style().gap.height);
    let mut frames = Vec::new();
    for tabs in groups(voice) {
        for (index, &tab) in tabs.iter().enumerate() {
            if index > 0 {
                y += row_gap;
            }
            let mut item = option(tab, tab == General, 3, &theme);
            let height = fixed(item.style().size.height);
            frames.push((tab, Bounds::new(point(x, y), size(width, height))));
            y += height;
        }
        y += fixed(list.gap.height);
    }
    frames
}

#[test]
fn sidebar_rows_fit_at_minimum_height_with_or_without_voice() {
    let offset: f32 = if cfg!(target_os = "macos") { 0. } else { -52. };
    let rect = |y: f32| Bounds::new(point(px(8.), px(y + offset)), size(px(169.), px(32.)));
    for (voice, developer_y) in [(false, 470.), (true, 504.)] {
        let rows = frames(voice);
        let frame = |tab| {
            rows.iter()
                .find(|(id, _)| *id == tab)
                .map(|(_, frame)| *frame)
        };
        assert_eq!(frame(Account), Some(rect(60.)));
        assert_eq!(frame(Machines), Some(rect(94.)));
        assert_eq!(frame(General), Some(rect(208.)));
        assert_eq!(frame(Voice), voice.then(|| rect(458.)));
        assert_eq!(frame(Developer), Some(rect(developer_y)));
        assert!(rows.iter().all(|(_, frame)| frame.bottom() <= px(560.)));
    }
}

#[test]
fn the_selected_row_leaves_room_for_the_tile_and_a_single_line_label() {
    let mut row = option(General, true, 0, &Theme::default());
    let style = row.style();
    let mut tile = General.section().tile(false);
    let icon = tile.style();
    let tile_left = fixed(list().style().padding.left) + fixed(style.padding.left);
    let title_left = tile_left + fixed(icon.size.width) + fixed(style.gap.width);
    assert_eq!(tile_left, px(16.));
    assert_eq!(fixed(icon.size.height), px(20.));
    assert_eq!(title_left, px(44.));
    assert_eq!(fixed(style.corner_radii.top_left), px(8.5));
    assert_eq!(fixed(style.text.font_size), px(13.));
    assert_eq!(style.text.font_weight, Some(FontWeight::NORMAL));
}
