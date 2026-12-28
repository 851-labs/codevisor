use super::*;
use crate::sidebar::roster::{
    Display,
    tests::{EMPTY, WORK, grouped},
};
use desktop_ui::sidebar_drag::Cue;
use gpui::{point, px, size};

fn bounds(top: f32, height: f32) -> Bounds<Pixels> {
    Bounds::new(point(px(28.), px(top)), size(px(250.), px(height)))
}

fn mouse(y: f32) -> Point<Pixels> {
    point(px(170.), px(y))
}

fn measured(rows: &[Row], first: usize) -> Layout {
    let mut layout = Layout::default();
    let mut top = 138.;
    for (index, &row) in rows.iter().enumerate() {
        let height = if matches!(row, Row::Bot(_)) { 80. } else { 32. };
        if index >= first {
            layout.measure(index, row, bounds(top, height), bounds(80., 600.));
        }
        top += height + 2.;
    }
    layout
}

fn lift(layout: &Layout, index: usize, press: f32) -> Lift {
    let frame = layout.pressed(index, mouse(press)).unwrap();
    Lift::new(frame, mouse(press), point(px(60.), px(10.)))
}

#[test]
fn a_bottom_edge_press_uses_the_lifted_bot_center_for_membership_then_insertion() {
    let roster = grouped();
    let rows = roster.rows(&Display::default());
    let layout = measured(&rows, 0);
    let source = Item::Bot("c".into());
    let lift = lift(&layout, 0, 202.);
    let at = |y| {
        layout
            .proposal(&roster, 0, &source, lift, mouse(y))
            .unwrap()
    };

    let header = at(266.);
    assert_eq!(header.target, Target::Bot(BotDrop::Header(WORK)));
    assert_eq!(header.cue, Cue::Header(bounds(220., 32.)));
    let line = at(277.);
    assert_eq!(
        line.target,
        Target::Bot(BotDrop::Insert {
            anchor: 2,
            after: false
        })
    );
    assert_eq!(line.cue, Cue::Line(bounds(253., 0.)));
}

#[test]
fn a_section_must_cross_the_center_of_the_whole_visible_block() {
    let mut roster = grouped();
    roster.sections.items.swap(0, 1);
    let mut display = Display::default();
    for (collapsed, selected, midpoint, edge) in [
        (false, None, 352., 451.),
        (true, Some("sa"), 311., 369.),
        (true, None, 270., 287.),
    ] {
        if collapsed {
            display.preferences.collapsed.insert(WORK);
        }
        display.select(selected.map(str::to_owned));
        let layout = measured(&roster.rows(&display), 0);
        let source = Item::Section(EMPTY);
        let lift = lift(&layout, 1, 222.);
        let at = |y| layout.proposal(&roster, 1, &source, lift, mouse(y));
        assert!(at(midpoint - 14.).is_none());
        let drop = at(midpoint - 13.).unwrap();
        assert_eq!(
            drop.target,
            Target::Section {
                anchor: WORK,
                after: true
            }
        );
        assert_eq!(drop.cue, Cue::Line(bounds(edge, 0.)));
    }
}

#[test]
fn the_current_header_is_an_insertion_boundary_even_with_a_scrolled_off_predecessor() {
    let roster = grouped();
    let rows = roster.rows(&Display::default());
    let layout = measured(&rows, 1);
    let source = Item::Bot("b".into());
    let lift = lift(&layout, 2, 294.);
    let at = |y| layout.proposal(&roster, 2, &source, lift, mouse(y));
    assert!(at(245.).is_none());
    let drop = at(225.).unwrap();
    assert_eq!(drop.cue, Cue::Line(bounds(219., 0.)));
    let Target::Bot(target) = drop.target else {
        panic!()
    };
    assert_eq!(
        target,
        BotDrop::Insert {
            anchor: 1,
            after: false
        }
    );
    let change = roster.placement(&rows, "b", target).unwrap().unwrap();
    assert!(!change.changes.is_empty());
    assert!(change.order.unwrap().position > roster.by_id("c").unwrap().position);
}

#[test]
fn saved_and_archived_rows_never_extend_the_last_section_or_accept_a_release() {
    let roster = grouped();
    let mut rows = roster.rows(&Display::default());
    rows.insert(5, Row::Saved(0, 0));
    let layout = measured(&rows, 0);
    let source = Item::Section(WORK);
    let lift = lift(&layout, 1, 236.);
    let at = |y| layout.proposal(&roster, 1, &source, lift, mouse(y));
    assert_eq!(at(448.).unwrap().cue, Cue::Line(bounds(451., 0.)));
    assert!(at(455.).is_none());
    assert!(at(490.).is_none());
    assert!(at(100.).is_none());
    assert!(layout.pressed(0, mouse(110.)).is_none());
}
