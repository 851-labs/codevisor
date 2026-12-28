use super::*;
use crate::desk::sidebar::groups::tests::connection;
use gpui::{point, px, size};
use serde_json::json;
use uuid::Uuid;

fn row(id: &str) -> Row {
    row_at(id, connection())
}

fn row_at(id: &str, owner: desktop_core::ConnectionId) -> Row {
    let ws = serde_json::from_value(json!({
        "id": id, "name": id, "handle": id, "projectId": "p",
        "serverId": "local", "isArchived": false, "createdAt": "2026-01-01T00:00:00Z"
    }))
    .unwrap();
    Row::new(owner, &ws, None)
}

fn rect(index: usize) -> Bounds<Pixels> {
    Bounds::new(
        point(px(10.), px(20. * index as f32)),
        size(px(250.), px(19.)),
    )
}

fn at(y: f32) -> Point<Pixels> {
    point(px(100.), px(y))
}

fn heading(n: u128) -> Id {
    Id::Custom(Uuid::from_u128(n))
}

fn layout() -> Regions {
    layout_for(connection())
}

fn layout_for(owner: desktop_core::ConnectionId) -> Regions {
    let row = |id: &str| row_at(id, owner);
    let mut regions = Regions::default();
    let root = row("root");
    let child = row("child");
    regions.header(2, &heading(1));
    regions.workspace(3, 0, &heading(1), &root, None, true);
    regions.tab(4, &root, "one".into());
    regions.tab(5, &root, "two".into());
    regions.boundary(6, 1);
    regions.workspace(6, 1, &heading(1), &child, Some(root.clone()), true);
    regions.tab(7, &child, "a".into());
    regions.boundary(8, 2);
    regions.workspace(8, 2, &heading(1), &row("leaf"), Some(child), true);
    regions.boundary(9, 1);
    regions.workspace(9, 1, &heading(1), &row("second"), Some(root), true);
    regions.boundary(10, 0);
    regions.workspace(10, 0, &heading(1), &row("other"), None, true);
    regions.header(11, &heading(2));
    regions.header(12, &Id::List);
    regions.workspace(13, 0, &Id::List, &row("last"), None, true);
    regions.header(14, &Id::Archive);
    regions.finish(21)
}

fn resolve(regions: &Regions, source: usize, y: f32) -> Option<Placement<'_>> {
    regions.resolve(&regions.entries[source], at(y), |i| Some(rect(i)))
}

#[test]
fn slots_include_tabs_and_descendants_until_the_next_sibling() {
    let regions = layout();
    let ranges: Vec<_> = regions
        .entries
        .iter()
        .map(|item| item.range.clone())
        .collect();
    assert_eq!(
        ranges,
        [
            2..11,
            3..10,
            4..5,
            5..6,
            6..9,
            7..8,
            8..9,
            9..10,
            10..11,
            11..12,
            12..14,
            13..14
        ]
    );
}

#[test]
fn a_custom_heading_crosses_the_entire_expanded_block_and_no_other_section_kind() {
    let regions = layout();
    assert!(resolve(&regions, 9, 130.).is_none());
    let earlier = resolve(&regions, 9, 129.5).unwrap();
    assert_eq!(earlier.destination.target, Target::Header(heading(1)));
    assert!(!earlier.after);
    let Cue::Line(line) = earlier.cue else {
        panic!("missing insertion line");
    };
    assert_eq!(line.top(), px(39.));
    let last = resolve(&regions, 0, 290.).unwrap();
    assert_eq!(last.destination.target, Target::Header(heading(2)));
    assert!(last.after);
    let Cue::Line(line) = last.cue else {
        panic!("missing insertion line");
    };
    assert_eq!(line.top(), px(240.));
}

#[test]
fn the_root_midpoint_includes_visual_descendants_and_header_drops_have_their_own_cue() {
    let regions = layout();
    assert!(resolve(&regions, 8, 130.).is_none());
    let earlier = resolve(&regions, 8, 129.).unwrap();
    assert_eq!(earlier.destination.target, regions.entries[1].target);
    assert!(!earlier.after);
    assert!(matches!(earlier.cue, Cue::Line(_)));
    let header = resolve(&regions, 8, 228.).unwrap();
    assert_eq!(header.destination.target, Target::Header(heading(2)));
    assert_eq!(header.cue, Cue::Header(rect(11)));
}

#[test]
fn children_can_only_land_by_effective_siblings_and_never_on_their_subtree() {
    let regions = layout();
    let child = &regions.entries[4];
    let sibling = &regions.entries[7];
    let candidates: Vec<_> = regions
        .entries
        .iter()
        .filter(|entry| entry.accepts(child))
        .map(|entry| &entry.target)
        .collect();
    assert_eq!(candidates, [&child.target, &sibling.target]);
    let earlier = resolve(&regions, 7, 149.).unwrap();
    assert_eq!(earlier.destination.target, child.target);
    assert!(resolve(&regions, 7, 150.).is_none());
    assert!(resolve(&regions, 6, 50.).is_none());
}

#[test]
fn only_tabs_in_the_same_workspace_and_connection_are_reorder_targets() {
    let regions = layout();
    let drop = resolve(&regions, 2, 119.).unwrap();
    assert_eq!(drop.destination.target, regions.entries[3].target);
    assert!(drop.after);
    assert!(resolve(&regions, 5, 40.).is_none());
    assert!(resolve(&regions, 2, 108.).is_none());
}

#[test]
fn disappearance_ambiguous_identity_and_missing_measurements_cannot_commit() {
    let mut regions = layout();
    let source = regions.entries[1].clone();
    assert!(
        regions
            .resolve(&source, at(260.), |i| (i != 9).then(|| rect(i)))
            .is_none()
    );
    regions.entries.push(source.clone());
    assert!(
        regions
            .resolve(&source, at(260.), |i| Some(rect(i)))
            .is_none()
    );
    regions
        .entries
        .retain(|entry| entry.target != source.target);
    assert!(
        regions
            .resolve(&source, at(260.), |i| Some(rect(i)))
            .is_none()
    );
}

#[test]
fn pinned_membership_is_not_offered_to_a_quiet_unpinnable_workspace() {
    let mut regions = Regions::default();
    regions.header(1, &Id::Pinned);
    regions.workspace(2, 0, &Id::Pinned, &row("pinned"), None, true);
    regions.header(3, &Id::List);
    regions.workspace(4, 0, &Id::List, &row("quiet"), None, false);
    let mut regions = regions.finish(5);
    assert!(resolve(&regions, 3, 24.).is_none());
    regions.entries[3].pinnable = true;
    assert_eq!(resolve(&regions, 3, 24.).unwrap().cue, Cue::Header(rect(1)));
}

#[test]
fn hovering_a_different_project_cannot_commit_a_move_within_the_source_project() {
    let mut regions = Regions::default();
    let a = Id::Project("alpha".into());
    let b = Id::Project("beta".into());
    let first = row("first");
    regions.header(0, &Id::List);
    regions.header(1, &a);
    regions.workspace(2, 0, &a, &first, None, true);
    regions.tab(3, &first, "file".into());
    regions.header(4, &b);
    regions.workspace(5, 0, &b, &row("second"), None, true);
    regions.boundary(6, 0);
    regions.workspace(6, 0, &b, &row("last"), None, true);
    let regions = regions.finish(7);
    for y in [27., 48., 72.] {
        assert!(resolve(&regions, 6, y).is_none());
    }
    let valid = resolve(&regions, 6, 105.).unwrap();
    assert_eq!(valid.destination.target, regions.entries[5].target);
    assert!(!valid.after);
}

#[test]
fn leaving_the_eligible_rows_or_returning_to_the_current_heading_is_inert() {
    let regions = layout();
    assert!(resolve(&regions, 10, 243.).is_none());
    assert!(resolve(&regions, 1, 305.).is_none());
    assert!(resolve(&regions, 2, 129.).is_none());
    assert!(resolve(&regions, 4, 231.).is_none());
}

#[test]
fn the_same_tab_layout_survives_redraws_but_a_removed_or_replaced_neighbor_cancels_the_drag() {
    let owner = connection();
    let original = layout_for(owner);
    let mut next = layout_for(owner);
    assert!(next.same_layout(&original));
    assert!(!original.same_layout(&layout()));
    next.entries.swap(2, 3);
    assert!(!next.same_layout(&original));
    next.entries.swap(2, 3);
    next.entries[3].row = Some(row("replacement"));
    assert!(!next.same_layout(&original));
    next.entries.remove(3);
    assert!(!next.same_layout(&original));
}

#[test]
fn pinned_workspace_drops_cannot_fall_through_the_list_to_an_archive() {
    let mut regions = Regions::default();
    regions.header(1, &Id::Pinned);
    regions.workspace(2, 0, &Id::Pinned, &row("pinned"), None, true);
    regions.header(3, &Id::List);
    regions.workspace(4, 0, &Id::List, &row("ordinary"), None, true);
    regions.header(5, &Id::Archive);
    let regions = regions.finish(7);
    assert!(resolve(&regions, 1, 116.).is_none());
    assert!(resolve(&regions, 1, 123.).is_none());
    assert!(resolve(&regions, 1, 30.).is_none());
    assert_eq!(resolve(&regions, 1, 70.).unwrap().cue, Cue::Header(rect(3)));
}
