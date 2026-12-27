use super::*;
use crate::desk::frame::tests::ordinary;
use uuid::Uuid;

const SOURCE: Uuid = Uuid::from_u128(7);

fn worktree(placement: NewTab) -> (NewTabLayout, Navigation, ServerState) {
    let mut nav = ordinary();
    nav.panes[0].id = SOURCE.to_string();
    nav.sessions[0].agent_session_id = Some("started".into());
    let mut sibling = nav.panes[0].clone();
    sibling.id = "sibling".into();
    sibling.pane_type = "terminal".into();
    sibling.resource_kind = Some("terminal".into());
    sibling.resource_id = Some("shell".into());
    nav.panes.push(sibling);
    let source = layout_target(&nav, "dev", Some(Uuid::nil()), None).unwrap();
    let mut state = ServerState::default();
    let layout = state.layouts.entry("w".into()).or_default();
    layout.reconcile(nav.panes.iter().map(|pane| pane.id.as_str()));
    layout.select("sibling");
    (NewTabLayout::new(source, placement), nav, state)
}

#[test]
fn new_tab_focus_belongs_to_one_explicit_local_picker_in_the_verified_workspace() {
    for (placement, split) in [
        (NewTab::Tab, None),
        (NewTab::Right, Some("horizontal")),
        (NewTab::Below, Some("vertical")),
    ] {
        let (request, mut nav, mut state) = worktree(placement);
        let original = nav.panes.clone();
        let blank = request.install(&mut nav, &mut state).unwrap();
        assert_eq!(state.selected.as_deref(), Some("w"));
        assert_eq!(nav.event_cursor, 1);
        assert_eq!(&nav.panes[..original.len()], original.as_slice());
        assert_eq!(nav.panes.len(), original.len() + 1);
        let pane = nav.pane(&blank.pane).unwrap();
        assert!(LocalTab::is_blank(pane));
        assert_eq!(pane.workspace_id, "w");
        assert!(pane.resource_id.is_none() && pane.resource_server_id.is_none());
        assert_eq!(state.local_tabs.len(), 1);
        assert!(!state.local_tabs[0].is_placeholder());

        let layout = &state.layouts["w"];
        assert_eq!(layout.focus, pane.id);
        assert!(layout.tab("sibling").is_some());
        let active = layout.docked().unwrap();
        let Some(orientation) = split else {
            assert_eq!(active.as_ref(), &Tree::Leaf(pane.id.clone()));
            assert_eq!(
                layout.tab(&SOURCE.to_string()),
                Some(&Tree::Leaf(SOURCE.to_string()))
            );
            continue;
        };
        let splits = active.splits();
        assert_eq!(splits.len(), 1);
        assert_eq!(splits[0].orientation, orientation);
        assert_eq!(splits[0].fractions, [0.5, 0.5]);
        assert_eq!(splits[0].children[0], [SOURCE.to_string()]);
        assert_eq!(splits[0].children[1], std::slice::from_ref(&pane.id));
    }
}

#[test]
fn standalone_new_tab_skips_hidden_content_and_splits_need_both_panes() {
    let (tab, _, _) = worktree(NewTab::Tab);
    for focused in [false, true] {
        assert_eq!(
            tab.ready(focused, |_| panic!("hidden tab loaded")).unwrap(),
            focused
        );
    }
    for placement in [NewTab::Right, NewTab::Below] {
        let (split, _, _) = worktree(placement);
        for (focused, loaded, ready) in [
            (true, false, false),
            (false, true, false),
            (true, true, true),
        ] {
            let actual = split
                .ready(focused, |source| {
                    assert_eq!(source.pane, SOURCE.to_string());
                    Ok(loaded)
                })
                .unwrap();
            assert_eq!(actual, ready);
        }
        let failed = split.ready(false, |_| anyhow::bail!("source unavailable"));
        assert_eq!(failed.unwrap_err().to_string(), "source unavailable");
    }
}

#[test]
fn changed_selection_replaced_picker_or_rearranged_split_cannot_be_captured() {
    let (request, mut nav, mut state) = worktree(NewTab::Below);
    let blank = request.install(&mut nav, &mut state).unwrap();
    assert!(request.install(&mut nav, &mut state).is_err());
    let selected = |state: &ServerState| request.selected(&nav, state);
    assert_eq!(selected(&state).unwrap(), blank);
    let source = SOURCE.to_string();
    let mut changed = state.clone();
    changed.selected = Some("other".into());
    assert!(selected(&changed).is_err());
    let mut changed = state.clone();
    changed.layouts.get_mut("w").unwrap().select(&source);
    assert!(selected(&changed).is_err());
    let mut changed = state.clone();
    changed.layouts.get_mut("w").unwrap().detach(&blank.pane);
    assert!(selected(&changed).is_err());
    let mut changed = state.clone();
    let layout = changed.layouts.get_mut("w").unwrap();
    layout.group(&blank.pane, &source, Direction::Right);
    assert!(selected(&changed).is_err());
    nav.panes.last_mut().unwrap().resource_server_id = Some("peer".into());
    assert!(request.selected(&nav, &state).is_err());
}
