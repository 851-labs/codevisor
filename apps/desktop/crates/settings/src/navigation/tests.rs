use super::*;

#[test]
fn keyboard_navigation_has_page_overlap_and_respects_the_scroll_extent() {
    assert_eq!(scroll_position("pagedown", 0., 1000., 480.), Some(-448.));
    assert_eq!(scroll_position("pageup", -50., 1000., 480.), Some(0.));
    assert_eq!(scroll_position("end", 0., 610., 480.), Some(-610.));
    assert_eq!(scroll_position("home", -570., 610., 480.), Some(0.));
    assert_eq!(scroll_position("pagedown", 0., 0., 480.), Some(0.));
    assert_eq!(scroll_position("enter", 0., 610., 480.), None);
}

#[test]
fn back_and_forward_follow_details_and_drop_deleted_items() {
    let mut history = History::default();
    history.visit(Page::Tab(Projects));
    history.visit(Page::Project("first".into()));
    assert!(history.travel(true));
    assert_eq!(history.current, Page::Tab(Projects));
    assert!(history.travel(false));
    history.forget_current();
    assert_eq!(history.current, Page::Tab(Projects));
    assert!(history.travel(true));
    assert_eq!(history.current, Page::Tab(General));
    history.visit(Page::Tab(Developer));
    assert!(!history.travel(false));
}

#[test]
fn machine_tabs_share_history_and_disable_both_directions_during_edits() {
    let mut history = History::default();
    history.visit(Page::Project("first".into()));
    history.visit(Page::Tab(Machines));
    history.visit(Page::Tab(Machines));
    history.visit(Page::Tab(Sandboxes));
    assert_eq!(history.buttons(false), (true, false));

    assert!(history.travel(true));
    assert_eq!(history.current, Page::Tab(Machines));
    assert_eq!(history.buttons(true), (false, false));
    assert_eq!(history.buttons(false), (true, true));
    assert!(history.travel(true));
    assert_eq!(history.current, Page::Project("first".into()));

    assert!(history.travel(false));
    assert_eq!(history.current, Page::Tab(Machines));
    assert!(history.travel(false));
    assert_eq!(history.current, Page::Tab(Sandboxes));
}
