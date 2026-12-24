use super::*;
use gpui::ListAlignment;

#[test]
fn collapse_targets_the_first_visible_section_excluding_list_overdraw() {
    let planning = Arc::new(EarlierHistory {
        key: "turn:planning:history".into(),
        recent: "planning-step".into(),
    });
    let implementation = Arc::new(EarlierHistory {
        key: "turn:implementation:history".into(),
        recent: "implementation-step".into(),
    });
    let rows = [
        (px(0.)..px(20.), Some(&planning)),
        (px(20.)..px(40.), None),
        (px(40.)..px(60.), Some(&implementation)),
    ];
    let visible = |top, bottom| first_visible_history(px(top)..px(bottom), rows.iter().cloned());
    assert_eq!(visible(19., 55.), Some(&planning));
    assert_eq!(visible(20., 39.), None);
    assert_eq!(visible(20., 40.), Some(&implementation));
    assert_eq!(visible(60., 80.), None);
}

#[test]
fn collapse_preserves_recent_row_offset_across_the_new_toggle() {
    let list = ListState::new(10, ListAlignment::Top, px(320.)).with_uniform_item_height(px(30.));
    list.splice(5..8, 1);
    for offset in [0., 11., 30., 83., 120.] {
        anchor_recent(&list, 5, px(30.), px(offset));
        let top = list.logical_scroll_top();
        let recent_top = px(30.) * (6 - top.item_ix) - top.offset_in_item;
        assert_eq!(recent_top, px(offset));
    }
}

#[test]
fn offscreen_or_unmeasured_recent_rows_use_the_swift_fallback() {
    for value in [None, Some(px(-1.)), Some(px(301.))] {
        assert_eq!(recent_offset(value, px(300.)), px(120.));
    }
    for offset in [0., 36., 300.] {
        assert_eq!(recent_offset(Some(px(offset)), px(300.)), px(offset));
    }
}
