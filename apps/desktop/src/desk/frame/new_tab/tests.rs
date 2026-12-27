use super::*;
use crate::desk::frame::tests::ordinary;
use desktop_core::navigation::Checkout;
use std::{fs, os::unix::fs::symlink};
use tempfile::TempDir;

const SOURCE: Uuid = Uuid::from_u128(7);
const FILE: Uuid = Uuid::from_u128(8);

fn navigation() -> Navigation {
    let mut nav = ordinary();
    nav.panes[0].id = SOURCE.to_string();
    nav.sessions[0].agent_session_id = Some("started".into());
    let mut sibling = nav.panes[0].clone();
    sibling.id = "sibling".into();
    sibling.pane_type = "terminal".into();
    sibling.resource_kind = Some("terminal".into());
    sibling.resource_id = Some("shell".into());
    nav.panes.push(sibling);
    nav
}

fn state_for(nav: &Navigation) -> ServerState {
    let mut state = ServerState::default();
    let layout = state.layouts.entry("w".into()).or_default();
    layout.reconcile(nav.panes.iter().map(|pane| pane.id.as_str()));
    layout.select("sibling");
    state
}

fn worktree(placement: NewTab) -> (NewTabLayout, Navigation, ServerState) {
    let nav = navigation();
    let layout = NewTabLayout::resolve(
        &nav,
        "dev",
        Some(Uuid::nil()),
        None,
        TabLayout::Picker(placement),
    )
    .unwrap();
    let state = state_for(&nav);
    (layout, nav, state)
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

fn checked_out(dir: &TempDir) -> Navigation {
    let mut nav = navigation();
    let root = dir.path().canonicalize().unwrap().join("project");
    fs::create_dir(&root).unwrap();
    let file = root.join("note.md");
    fs::write(&file, "# Notes").unwrap();
    let checkout = Checkout {
        id: "main".into(),
        server_id: Some("dev".into()),
        project_id: Some("p".into()),
        path: root.display().to_string(),
        ..Default::default()
    };
    nav.workspaces[0].default_checkout_id = Some(checkout.id.clone());
    nav.workspaces[0].root_directory = Some(checkout.path.clone());
    nav.workspaces[0].main_session_id = Some(nav.sessions[0].id.clone());
    nav.sessions[0].checkout_id = Some(checkout.id.clone());
    nav.sessions[0].cwd = Some(checkout.path.clone());
    nav.panes[0].checkout_id = Some(checkout.id.clone());
    nav.panes.push(Pane {
        id: FILE.to_string(),
        pane_type: "file".into(),
        resource_kind: Some("file".into()),
        resource_id: Some(file.display().to_string()),
        ..nav.panes[0].clone()
    });
    nav.checkouts.push(checkout);
    nav
}

fn side_chat(nav: &Navigation) -> Result<NewTabLayout> {
    NewTabLayout::resolve(
        nav,
        "dev",
        Some(Uuid::nil()),
        None,
        TabLayout::SideChat(NewTab::Tab),
    )
}

#[test]
fn side_chat_selects_an_empty_chat_in_the_source_checkout_without_a_session() {
    let dir = tempfile::tempdir().unwrap();
    let original = checked_out(&dir);
    for (chat, file, source) in [(Some(Uuid::nil()), None, SOURCE), (None, Some(FILE), FILE)] {
        for placement in [NewTab::Tab, NewTab::Right, NewTab::Below] {
            let mut nav = original.clone();
            let mut state = state_for(&nav);
            let mode = TabLayout::SideChat(placement);
            let layout = NewTabLayout::resolve(&nav, "dev", chat, file, mode).unwrap();
            let selected = layout.install(&mut nav, &mut state).unwrap();
            let pane = nav.pane(&selected.pane).unwrap();
            assert_eq!(state.layouts["w"].focus, pane.id);
            assert_eq!(pane.workspace_id, "w");
            assert_eq!(pane.provider_id, "codevisor");
            assert_eq!(pane.pane_type, "chat");
            assert_eq!(nav.pane_title(pane), "New Chat");
            assert_eq!(pane.checkout_id.as_deref(), Some("main"));
            assert!(pane.resource_id.is_none() && pane.resource_kind.is_none());
            assert!(pane.resource_server_id.is_none());
            assert_eq!(nav.sessions.len(), 1);
            assert_eq!(nav.event_cursor, original.event_cursor);
            assert_eq!(
                &nav.panes[..original.panes.len()],
                original.panes.as_slice()
            );
            assert_eq!(nav.panes.len(), original.panes.len() + 1);
            let current = NewTabLayout::resolve(&nav, "dev", chat, file, mode).unwrap();
            assert_eq!(current.selected(&nav, &state).unwrap(), selected);
            let mut visible = Vec::new();
            assert!(
                current
                    .ready(true, |target| {
                        visible.push(target.pane.clone());
                        Ok(true)
                    })
                    .unwrap()
            );
            if placement == NewTab::Tab {
                assert!(visible.is_empty());
            } else {
                assert_eq!(visible, [source.to_string()]);
            }
            nav.panes.last_mut().unwrap().checkout_id = Some("other".into());
            assert!(current.selected(&nav, &state).is_err());
        }
    }
}

#[test]
fn side_chat_requires_unique_active_local_checkout_and_matching_chat_and_workspace() {
    let dir = tempfile::tempdir().unwrap();
    let original = checked_out(&dir);
    assert!(side_chat(&original).is_ok());
    for change in [
        |nav: &mut Navigation| nav.workspaces[0].default_checkout_id = None,
        |nav: &mut Navigation| nav.workspaces[0].root_directory = Some("/elsewhere".into()),
        |nav: &mut Navigation| nav.workspaces[0].main_session_id = Some("missing".into()),
        |nav: &mut Navigation| nav.panes[0].checkout_id = Some("stale".into()),
        |nav: &mut Navigation| nav.sessions[0].checkout_id = Some("stale".into()),
        |nav: &mut Navigation| nav.sessions[0].cwd = Some("/elsewhere".into()),
        |nav: &mut Navigation| nav.sessions[0].is_detached = true,
        |nav: &mut Navigation| nav.checkouts[0].server_id = Some("peer".into()),
        |nav: &mut Navigation| nav.checkouts[0].project_id = Some("other".into()),
        |nav: &mut Navigation| nav.checkouts[0].retired_at = Some("1".into()),
        |nav: &mut Navigation| nav.checkouts.clear(),
        |nav: &mut Navigation| nav.checkouts.push(nav.checkouts[0].clone()),
        |nav: &mut Navigation| {
            let mut duplicate = nav.checkouts[0].clone();
            duplicate.id = "second".into();
            nav.checkouts.push(duplicate);
        },
    ] {
        let mut nav = original.clone();
        change(&mut nav);
        assert!(layout_target(&nav, "dev", Some(Uuid::nil()), None).is_ok());
        assert!(side_chat(&nav).is_err(), "{nav:?}");
    }
}

#[test]
fn a_file_cannot_use_the_main_chat_fallback_to_open_side_chat_from_another_checkout() {
    let dir = tempfile::tempdir().unwrap();
    let mut nav = checked_out(&dir);
    let mut other = nav.checkouts[0].clone();
    other.id = "other".into();
    other.path.push_str("-other");
    fs::create_dir(&other.path).unwrap();
    nav.panes.last_mut().unwrap().checkout_id = Some(other.id.clone());
    nav.checkouts.push(other);
    assert!(layout_target(&nav, "dev", None, Some(FILE)).is_ok());
    assert!(
        NewTabLayout::resolve(
            &nav,
            "dev",
            None,
            Some(FILE),
            TabLayout::SideChat(NewTab::Right),
        )
        .is_err()
    );
}

#[test]
fn side_chat_does_not_follow_a_redirect_or_a_replaced_directory_between_displays() {
    let dir = tempfile::tempdir().unwrap();
    let nav = checked_out(&dir);
    let initial = side_chat(&nav).unwrap();
    let root = &nav.checkouts[0].path;
    let previous = dir.path().join("previous");
    fs::rename(root, &previous).unwrap();
    assert!(side_chat(&nav).is_err());
    symlink(&previous, root).unwrap();
    assert!(side_chat(&nav).is_err());
    fs::remove_file(root).unwrap();
    fs::create_dir(root).unwrap();
    let replacement = side_chat(&nav).unwrap();
    assert!(initial.checkout != replacement.checkout);
}
