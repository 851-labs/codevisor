use super::*;

fn empty() -> Navigation {
    let mut nav = workspace("code", false);
    nav.panes.clear();
    nav
}

fn selected() -> ServerState {
    ServerState {
        selected: Some("code".into()),
        ..ServerState::default()
    }
}

fn sync(state: &mut ServerState, nav: &mut Navigation) -> bool {
    state.reconcile_tabs(nav, Some("host"), None, |_| false, |_| None, |_, _, _| {})
}

fn picker<'a>(state: &'a ServerState, nav: &Navigation) -> &'a str {
    assert_eq!(state.selected.as_deref(), Some("code"));
    let [tab] = state.local_tabs.as_slice() else {
        panic!("expected one picker")
    };
    let layout = &state.layouts["code"];
    assert_eq!(layout.tabs.len(), 1);
    assert_eq!(layout.focus, tab.id);
    assert_eq!(layout.docked().unwrap().first(), tab.id);
    let pane = nav.pane(&tab.id).unwrap();
    assert_eq!(pane.workspace_id, "code");
    assert!(LocalTab::is_blank(pane));
    assert_eq!(nav.pane_title(pane), "New tab");
    assert_eq!(nav.panes_for("code").filter(|p| supported(p)).count(), 1);
    &tab.id
}

fn add_tab(state: &mut ServerState) -> String {
    let tab = LocalTab::with_id("code", Uuid::from_u128(1).to_string());
    state
        .layouts
        .get_mut("code")
        .unwrap()
        .add_local(&tab, None, true)
        .unwrap();
    let id = tab.id.clone();
    state.local_tabs.push(tab);
    id
}

#[test]
fn selected_empty_snapshot_has_one_local_picker_across_deltas_refresh_and_restart() {
    let mut state = selected();
    let mut nav = empty();
    assert!(sync(&mut state, &mut nav));
    let id = picker(&state, &nav).to_owned();
    assert!(!sync(&mut state, &mut nav));
    assert_eq!(picker(&state, &nav), id);
    let mut restored = serde_json::from_value(serde_json::to_value(&state).unwrap()).unwrap();
    for _ in 0..2 {
        nav = empty();
        assert!(!sync(&mut restored, &mut nav));
        assert_eq!(picker(&restored, &nav), id);
        assert_eq!(restored.layouts, state.layouts);
    }
}

#[test]
fn selecting_after_sync_ignores_unsupported_records_without_mutating_them() {
    let mut nav = workspace("code", false);
    nav.panes[0].provider_id = "unknown".into();
    nav.panes[1].pane_type = "new-tab".into();
    nav.panes[2].pane_type = "transcript".into();
    let records = nav.panes.clone();
    let mut state = ServerState::default();
    assert!(!sync(&mut state, &mut nav));
    assert!(state.layouts.is_empty());
    assert!(state.local_tabs.is_empty());
    state.selected = Some("code".into());
    assert!(state.ensure_picker(&mut nav, Some("host")));
    assert!(!state.ensure_picker(&mut nav, Some("host")));
    let id = picker(&state, &nav).to_owned();
    assert!(!sync(&mut state, &mut nav));
    assert_eq!(picker(&state, &nav), id);
    assert_eq!(nav.panes[..records.len()], records);
}

#[test]
fn an_archived_empty_tab_can_be_selected_beside_a_chat_without_creating_a_picker() {
    let mut nav = workspace("code", false);
    let mut state = selected();
    let side = &mut nav.panes[1];
    side.pane_type = "new-tab".into();
    side.resource_kind = None;
    side.resource_id = None;
    nav.workspaces[0].is_archived = true;
    sync(&mut state, &mut nav);
    let layout = state.layouts.get_mut("code").unwrap();
    assert_eq!(layout.focus, "primary");
    layout.select("side");
    assert_eq!(layout.focus, "side");
    sync(&mut state, &mut nav);
    assert_eq!(state.layouts["code"].active().unwrap().first(), "side");
    assert!(state.local_tabs.is_empty());

    nav.workspaces[0].is_archived = false;
    sync(&mut state, &mut nav);
    assert!(
        !state.layouts["code"]
            .tabs
            .iter()
            .any(|tab| tab.contains("side"))
    );
    assert!(state.local_tabs.is_empty());
}

#[test]
fn last_real_pane_removed_gets_a_fresh_picker_but_deletion_drops_the_workspace() {
    let mut nav = workspace("code", false);
    nav.panes.truncate(1);
    let mut state = selected();
    sync(&mut state, &mut nav);
    let removed = nav.panes.pop().unwrap();
    assert!(sync(&mut state, &mut nav));
    let id = picker(&state, &nav).to_owned();
    assert_ne!(id, removed.id);
    assert!(!sync(&mut state, &mut nav));
    assert_eq!(picker(&state, &nav), id);
    nav.workspaces.clear();
    nav.panes.push(removed);
    assert!(sync(&mut state, &mut nav));
    assert!(state.selected.is_none());
    assert!(state.local_tabs.is_empty());
    assert!(state.layouts.is_empty());
    assert!(nav.pane(&id).is_none());
    nav = empty();
    assert!(!sync(&mut state, &mut nav));
    assert!(state.layouts.is_empty());
}

#[test]
fn only_the_verified_active_workspace_can_host_a_picker() {
    for change in 0..4 {
        let mut nav = empty();
        let mut state = selected();
        sync(&mut state, &mut nav);
        match change {
            0 => nav.workspaces[0].is_archived = true,
            1 => nav.workspaces[0].server_id = "other".into(),
            2 => nav.workspaces.push(nav.workspaces[0].clone()),
            _ => nav.workspaces.clear(),
        }
        sync(&mut state, &mut nav);
        assert!(state.local_tabs.is_empty(), "change {change}");
        assert!(state.layouts.is_empty());
        assert!(nav.panes.is_empty());
    }
    let mut bot = empty();
    bot.projects[0].is_bot = true;
    let mut state = selected();
    assert!(!sync(&mut state, &mut bot));
    assert!(state.layouts.is_empty());
}

#[test]
fn workspace_before_project_and_pane_keeps_the_same_tab_when_the_project_loads() {
    let mut state = selected();
    let mut nav = empty();
    let project = nav.projects.pop().unwrap();
    assert!(sync(&mut state, &mut nav));
    let id = picker(&state, &nav).to_owned();
    nav.projects.push(project);
    assert!(!sync(&mut state, &mut nav));
    assert_eq!(picker(&state, &nav), id);
}

#[test]
fn a_replaced_workspace_or_pane_id_never_inherits_the_old_placeholder() {
    for change in 0..3 {
        let mut state = selected();
        let mut nav = empty();
        sync(&mut state, &mut nav);
        let old = picker(&state, &nav).to_owned();
        match change {
            0 => nav.workspaces[0].created_at = "later".into(),
            1 => nav.workspaces[0].project_id = "different".into(),
            _ => {
                let mut other = workspace("other", false);
                other.panes[0].id = old.clone();
                nav.workspaces.extend(other.workspaces);
                nav.panes.extend(other.panes);
            }
        }
        assert!(sync(&mut state, &mut nav));
        assert_ne!(picker(&state, &nav), old);
    }
}

#[test]
fn first_arrivals_keep_the_tab_and_the_authoritative_pane_ids_once() {
    let mut state = selected();
    let mut nav = empty();
    sync(&mut state, &mut nav);
    let id = picker(&state, &nav).to_owned();
    let mut changes = Vec::new();
    let mut incoming = workspace("code", false);
    let original = incoming.panes.clone();
    assert!(state.reconcile_tabs(
        &mut incoming,
        Some("host"),
        None,
        |_| false,
        |_| None,
        |ws, old, new| {
            assert_eq!(ws, "code");
            changes.push((old.to_owned(), new.to_owned()));
        }
    ));
    assert_eq!(changes, [(id.clone(), "primary".to_owned())]);
    assert_eq!(incoming.panes, original);
    assert!(state.local_tabs.is_empty());
    let layout = state.layouts["code"].clone();
    assert_eq!(layout.focus, "primary");
    assert_eq!(layout.tab_id(layout.active().unwrap()), id);
    assert_eq!(layout.tabs.len(), 3);
    assert!(!sync(&mut state, &mut incoming));
    assert_eq!(state.layouts["code"], layout);
    assert_eq!(incoming.panes, original);
}

#[test]
fn a_converted_new_tab_keeps_its_draft_and_removes_the_unused_initial_picker() {
    let mut state = selected();
    let mut nav = empty();
    sync(&mut state, &mut nav);
    let initial = picker(&state, &nav).to_owned();
    let id = add_tab(&mut state);
    sync(&mut state, &mut nav);
    let mut draft = workspace("code", false).panes.remove(1);
    draft.id = id.clone();
    draft.resource_id = None;
    draft.resource_kind = None;
    nav.panes.push(draft.clone());
    assert!(sync(&mut state, &mut nav));
    assert!(nav.pane(&initial).is_none());
    assert_eq!(nav.panes, [draft]);
    assert!(state.local_tabs.is_empty());
    assert_eq!(state.layouts["code"].focus, id);
    assert_eq!(state.layouts["code"].tabs.len(), 1);
    nav.panes.push(workspace("code", false).panes.remove(2));
    sync(&mut state, &mut nav);
    assert_eq!(state.layouts["code"].focus, id);
    assert_eq!(state.layouts["code"].tabs.len(), 2);
}

#[test]
fn an_unrelated_arrival_cannot_take_a_reserved_picker_or_another_workspace_selection() {
    let mut state = selected();
    let mut nav = empty();
    sync(&mut state, &mut nav);
    let id = picker(&state, &nav).to_owned();
    nav.panes.push(workspace("code", false).panes.remove(2));
    nav.workspaces
        .push(workspace("second", false).workspaces.remove(0));
    state.selected = Some("second".into());
    state.reconcile_tabs(
        &mut nav,
        Some("host"),
        None,
        |p| p == id,
        |_| None,
        |_, _, _| panic!(),
    );
    assert_eq!(state.selected.as_deref(), Some("second"));
    let other = state.layouts["second"].focus.clone();
    assert_eq!(state.layouts["code"].focus, id);
    assert_eq!(state.layouts["code"].tabs.len(), 2);
    assert!(LocalTab::is_blank(nav.pane(&id).unwrap()));
    let mut created = workspace("code", false).panes.remove(1);
    created.id = id.clone();
    nav.panes.push(created);
    sync(&mut state, &mut nav);
    assert_eq!(state.selected.as_deref(), Some("second"));
    assert_eq!(state.layouts["second"].focus, other);
    assert_eq!(state.layouts["code"].focus, id);
    assert_eq!(state.local_tabs.len(), 1);
    assert_eq!(state.local_tabs[0].id, other);
}

#[test]
fn a_deliberate_picker_beside_real_panes_keeps_focus_and_survives_their_removal() {
    let mut state = selected();
    let mut nav = workspace("code", false);
    sync(&mut state, &mut nav);
    let id = add_tab(&mut state);
    for _ in 0..2 {
        assert!(!sync(&mut state, &mut nav));
        assert_eq!(state.layouts["code"].focus, id);
        assert_eq!(state.layouts["code"].tabs.len(), 4);
    }
    nav = empty();
    sync(&mut state, &mut nav);
    assert_eq!(picker(&state, &nav), id);
    nav = workspace("code", false);
    sync(&mut state, &mut nav);
    assert_eq!(state.layouts["code"].focus, id);
    assert_eq!(state.layouts["code"].tabs.len(), 4);
    assert!(LocalTab::is_blank(nav.pane(&id).unwrap()));
}

#[test]
fn an_unverified_feed_neither_projects_tabs_nor_forgets_the_parked_selection() {
    let mut state = selected();
    sync(&mut state, &mut empty());
    let id = add_tab(&mut state);
    let before = serde_json::to_value(&state).unwrap();
    for mut nav in [Navigation::default(), empty(), workspace("code", false)] {
        assert!(!state.reconcile_tabs(
            &mut nav,
            None,
            None,
            |_| false,
            |_| None,
            |_, _, _| panic!()
        ));
        assert_eq!(serde_json::to_value(&state).unwrap(), before);
        assert!(!nav.panes.iter().any(LocalTab::matches));
    }
    let mut live = workspace("code", false);
    assert!(sync(&mut state, &mut live));
    assert_eq!(state.selected.as_deref(), Some("code"));
    assert_eq!(state.layouts["code"].focus, id);
    assert_eq!(state.local_tabs.len(), 1);
    assert_eq!(state.local_tabs[0].id, id);
    assert!(LocalTab::is_blank(live.pane(&id).unwrap()));
}

fn split_picker() -> (ServerState, Navigation, String, String) {
    use crate::layout::{Direction, Tree};
    let mut state = selected();
    let mut nav = empty();
    sync(&mut state, &mut nav);
    let first = picker(&state, &nav).to_owned();
    let next = LocalTab::with_id("code", Uuid::from_u128(9).to_string());
    let second = next.id.clone();
    let layout = state.layouts.get_mut("code").unwrap();
    layout
        .add_local(&next, Some((&first, Direction::Right)), true)
        .unwrap();
    let Tree::Split { ratio, .. } = &mut layout.tabs[0] else {
        panic!("missing split")
    };
    *ratio = 0.38;
    state.local_tabs.push(next);
    sync(&mut state, &mut nav);
    (state, nav, first, second)
}

#[test]
fn converting_the_focused_split_keeps_both_leaves_in_both_response_orders() {
    for snapshot_first in [true, false] {
        let (mut state, mut nav, first, second) = split_picker();
        let before = state.layouts["code"].clone();
        let mut terminal = workspace("code", false).panes.remove(1);
        terminal.id = second.clone();
        terminal.pane_type = "terminal".into();
        terminal.resource_kind = None;
        terminal.resource_id = None;
        if snapshot_first {
            nav = empty();
        }
        nav.panes.retain(|p| p.id != second);
        nav.panes.push(terminal.clone());
        assert!(state.reconcile_tabs(
            &mut nav,
            Some("host"),
            None,
            |id| snapshot_first && id == second,
            |_| None,
            |_, _, _| panic!()
        ));
        for _ in 0..2 {
            nav = empty();
            nav.panes.push(terminal.clone());
            sync(&mut state, &mut nav);
            assert_eq!(state.layouts["code"].tabs, before.tabs);
            assert_eq!(state.layouts["code"].focus, second);
            assert_eq!(
                state.layouts["code"].tab_id(state.layouts["code"].active().unwrap()),
                first
            );
            assert_eq!(state.local_tabs.len(), 1);
            assert!(LocalTab::is_blank(nav.pane(&first).unwrap()));
            assert_eq!(nav.panes.len(), 2);
        }
    }
}

#[test]
fn first_external_pane_replaces_only_the_focused_leaf_even_after_relaunch() {
    for right in [true, false] {
        let (mut state, _, first, second) = split_picker();
        if !right {
            state.layouts.get_mut("code").unwrap().select(&first);
        }
        let mut before = state.layouts["code"].clone();
        let (target, kept) = if right {
            (&second, &first)
        } else {
            (&first, &second)
        };
        before.replace_leaf(target, "primary");
        let mut nav = workspace("code", false);
        nav.panes.drain(..2);
        let mut reloaded: ServerState =
            serde_json::from_value(serde_json::to_value(&state).unwrap()).unwrap();
        assert!(reloaded.reconcile_tabs(
            &mut nav,
            Some("host"),
            None,
            |_| false,
            |_| None,
            |ws, old, new| assert_eq!((ws, old, new), ("code", target.as_str(), "primary"))
        ));
        assert_eq!(reloaded.local_tabs.len(), 1);
        assert_eq!(&reloaded.local_tabs[0].id, kept);
        assert!(LocalTab::is_blank(nav.pane(kept).unwrap()));
        assert_eq!(nav.panes.len(), 2);
        assert_eq!(reloaded.layouts["code"].tabs, before.tabs);
        assert_eq!(reloaded.layouts["code"].focus, "primary");
        assert_eq!(
            reloaded.layouts["code"].tab_id(reloaded.layouts["code"].active().unwrap()),
            first
        );
        assert!(!sync(&mut reloaded, &mut nav));
    }
}

#[test]
fn local_close_on_retained_navigation_survives_reattachment() {
    let (mut state, mut nav, first, second) = split_picker();
    state.local_tabs.retain(|tab| tab.id != second);
    sync(&mut state, &mut nav);
    assert_eq!(picker(&state, &nav), first);
    for _ in 0..2 {
        nav = empty();
        assert!(!sync(&mut state, &mut nav));
        assert_eq!(picker(&state, &nav), first);
    }
}
