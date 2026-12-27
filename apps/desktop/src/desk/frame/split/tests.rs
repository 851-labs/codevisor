use super::*;
use serde_json::json;
use std::{fs, os::unix::fs::symlink};
use tempfile::TempDir;

const MAIN: Uuid = Uuid::from_u128(0xa0);
const CHAT: Uuid = Uuid::from_u128(0xab);
const CHAT_PANE: Uuid = Uuid::from_u128(0xca);
const LEFT: Uuid = Uuid::from_u128(0xde);
const RIGHT: Uuid = Uuid::from_u128(0xef);
const VIEWPORT: Size = Size {
    width: 1280.,
    height: 820.,
};

fn worktree(dir: &TempDir) -> Navigation {
    let root = dir.path().canonicalize().unwrap();
    let main = root.join("main");
    let topic = root.join("topic");
    fs::create_dir(&main).unwrap();
    fs::create_dir(&topic).unwrap();
    let left = main.join("notes.md");
    let right = topic.join("lib.rs");
    fs::write(&left, "# Left").unwrap();
    fs::write(&right, "fn right() {}").unwrap();
    serde_json::from_value(json!({
        "eventCursor":7,
        "projects":[{"id":"p","name":"Project","locations":[]}],
        "workspaces":[{"id":"w","projectId":"p","serverId":"dev","name":"Notes",
            "handle":"notes","isArchived":false,"createdAt":"1","mainSessionId":MAIN,
            "defaultCheckoutId":"main","rootDirectory":main}],
        "checkouts":[
            {"id":"main","projectId":"p","serverId":"dev","path":main},
            {"id":"topic","projectId":"p","serverId":"dev","path":topic}
        ],
        "sessions":[
            {"id":MAIN,"serverId":"dev","workspaceId":"w","projectId":"p","title":"Main",
                "harnessId":"local","agentSessionId":"first","createdAt":"1","checkoutId":"main","cwd":main},
            {"id":CHAT,"serverId":"dev","workspaceId":"w","projectId":"p","title":"Side",
                "harnessId":"local","agentSessionId":"second","createdAt":"2","checkoutId":"topic","cwd":topic}
        ],
        "panes":[
            {"id":CHAT_PANE,"workspaceId":"w","providerId":"codevisor","paneType":"chat","checkoutId":"topic",
                "title":"Side","resourceKind":"session","resourceId":CHAT,"revision":1,"createdAt":"2"},
            {"id":LEFT,"workspaceId":"w","providerId":"codevisor","paneType":"file",
                "title":"Notes","resourceKind":"file","resourceId":left,"checkoutId":"main","revision":1,"createdAt":"3"},
            {"id":RIGHT,"workspaceId":"w","providerId":"codevisor","paneType":"file","resourceServerId":"dev",
                "title":"Library","resourceKind":"file","resourceId":right,"checkoutId":"topic","revision":1,"createdAt":"4"},
            {"id":MAIN,"workspaceId":"w","providerId":"codevisor","paneType":"chat",
                "title":"Main","resourceKind":"session","resourceId":MAIN,"revision":1,"createdAt":"1"}
        ]
    })).unwrap()
}

fn chat_split(nav: &Navigation) -> Result<Split> {
    Split::resolve(nav, "dev", Some(CHAT), None, FileLayout::Split(RIGHT))
}

fn file_split(nav: &Navigation) -> Result<Split> {
    Split::resolve(nav, "dev", None, Some(LEFT), FileLayout::Split(RIGHT))
}

fn layout(nav: &Navigation) -> Layout {
    let mut layout = Layout::default();
    layout.reconcile(nav.panes.iter().rev().map(|pane| pane.id.as_str()));
    layout
}

#[test]
fn a_local_scratch_project_can_focus_a_side_chat_or_source_file_on_the_left() {
    let dir = tempfile::tempdir().unwrap();
    let mut nav = worktree(&dir);
    nav.projects[0].is_scratch = true;
    nav.panes[2].id = RIGHT.to_string().to_ascii_uppercase();
    for (target, primary) in [(chat_split(&nav), CHAT_PANE), (file_split(&nav), LEFT)] {
        let split = target.unwrap();
        let mut layout = layout(&nav);
        split.install(&mut layout, VIEWPORT).unwrap();

        assert_eq!(layout.focus, primary.to_string());
        let tree = layout.docked().unwrap();
        let splits = tree.splits();
        assert_eq!(splits.len(), 1);
        assert_eq!(splits[0].orientation, "horizontal");
        assert_eq!(splits[0].fractions, [0.5, 0.5]);
        assert_eq!(splits[0].children[0], [primary.to_string()]);
        assert_eq!(
            splits[0].children[1],
            [RIGHT.to_string().to_ascii_uppercase()]
        );
        assert!(layout.tab(&MAIN.to_string()).is_some());
    }
}

#[test]
fn a_floating_file_leaves_the_full_chat_or_file_selected_behind_it() {
    let dir = tempfile::tempdir().unwrap();
    let mut nav = worktree(&dir);
    let right = RIGHT.to_string().to_ascii_uppercase();
    nav.panes[2].id.clone_from(&right);
    for (tab, file, primary) in [(Some(CHAT), None, CHAT_PANE), (None, Some(LEFT), LEFT)] {
        let pair = Split::resolve(&nav, "dev", tab, file, FileLayout::Float(RIGHT)).unwrap();
        let mut layout = layout(&nav);
        pair.install(&mut layout, VIEWPORT).unwrap();
        let primary = primary.to_string();
        assert_eq!(layout.focus, primary);
        assert_eq!(
            layout.docked().as_deref(),
            Some(&Tree::Leaf(primary.clone()))
        );
        assert_eq!(layout.cards().count(), 1);
        let card = layout.cards().next().unwrap();
        assert_eq!(card.pane, right);
        assert!(card.frame.is_some());
        assert!(layout.tab(&MAIN.to_string()).is_some());

        let mut changed = layout.clone();
        changed.select(&right);
        assert!(pair.ready(&changed, |_| Ok(true)).is_err());
        assert!(layout.dock(&right));
        layout.select(&primary);
        assert!(pair.ready(&layout, |_| Ok(true)).is_err());
    }
}

#[test]
fn the_card_waits_for_measured_bounds_and_returns_to_the_top_right_on_each_display() {
    let dir = tempfile::tempdir().unwrap();
    let nav = worktree(&dir);
    let pair = Split::resolve(&nav, "dev", Some(CHAT), None, FileLayout::Float(RIGHT)).unwrap();
    let mut layout = layout(&nav);
    pair.install(&mut layout, VIEWPORT).unwrap();
    assert!(!pair.position_ready(&mut layout, Size::default()).unwrap());
    for (width, height, x, card_width, card_height) in [
        (960., 720., 528., 420., 480.),
        (640., 320., 208., 420., 296.),
        (400., 300., 12., 376., 276.),
        (304., 204., 12., 280., 180.),
        (1120., 760., 688., 420., 480.),
    ] {
        let area = Size { width, height };
        assert!(!pair.position_ready(&mut layout, area).unwrap());
        assert!(pair.position_ready(&mut layout, area).unwrap());
        let card = layout.cards().next().unwrap();
        assert_eq!(
            card.frame,
            Some(CardFrame {
                x,
                y: 12.,
                width: card_width,
                height: card_height
            })
        );
        assert_eq!(layout.focus, CHAT_PANE.to_string());
    }
    let too_small = Size {
        width: 303.,
        height: 204.,
    };
    assert!(pair.position_ready(&mut layout, too_small).is_err());
}

#[test]
fn readiness_requires_both_current_panes_and_propagates_a_failed_load() {
    let dir = tempfile::tempdir().unwrap();
    let nav = worktree(&dir);
    for requested in [FileLayout::Split(RIGHT), FileLayout::Float(RIGHT)] {
        let split = Split::resolve(&nav, "dev", Some(CHAT), None, requested).unwrap();
        let mut layout = layout(&nav);
        split.install(&mut layout, VIEWPORT).unwrap();
        let chat = CHAT_PANE.to_string();
        let file = RIGHT.to_string();
        let ready = |loaded: &[&str]| {
            split.ready(&layout, |target| Ok(loaded.contains(&target.pane.as_str())))
        };
        assert!(!ready(&[&chat]).unwrap());
        assert!(!ready(&[&file]).unwrap());
        assert!(ready(&[&file, &chat]).unwrap());
        for failed in [chat, file] {
            let result = split.ready(&layout, |target| {
                ensure!(target.pane != failed, "load failed");
                Ok(true)
            });
            assert_eq!(result.unwrap_err().to_string(), "load failed");
        }
    }
}

#[test]
fn missing_tabs_are_never_created_and_a_changed_split_cannot_settle() {
    let dir = tempfile::tempdir().unwrap();
    let nav = worktree(&dir);
    let split = file_split(&nav).unwrap();
    let left = LEFT.to_string();
    let right = RIGHT.to_string();
    let mut missing = Layout::default();
    missing.reconcile([left.as_str()]);
    assert!(split.install(&mut missing, VIEWPORT).is_err());
    assert_eq!(missing.active(), Some(&Tree::Leaf(left.clone())));

    let mut original = layout(&nav);
    split.install(&mut original, VIEWPORT).unwrap();
    let rejected = |layout: &Layout| assert!(split.ready(layout, |_| Ok(true)).is_err());
    let mut changed = original.clone();
    changed.select(&right);
    rejected(&changed);
    let mut changed = original.clone();
    assert!(changed.float(&right));
    changed.select(&left);
    rejected(&changed);
    let mut changed = original.clone();
    assert!(changed.resize_at(&left, &right, 400., 1201.));
    rejected(&changed);
    for direction in [Direction::Down, Direction::Left] {
        let mut changed = layout(&nav);
        changed.group(&right, &left, direction);
        changed.select(&left);
        rejected(&changed);
    }
}

#[test]
fn even_valid_local_tabs_cannot_span_two_workspaces_in_one_project() {
    let dir = tempfile::tempdir().unwrap();
    let mut nav = worktree(&dir);
    let mut other = nav.workspaces[0].clone();
    other.id = "another".into();
    other.main_session_id = None;
    nav.workspaces.push(other);
    nav.panes[2].workspace_id = "another".into();
    assert_eq!(
        file_destination(&nav, "dev", RIGHT).unwrap().workspace,
        "another"
    );
    assert!(chat_split(&nav).is_err());
    assert!(file_split(&nav).is_err());
    assert!(Split::resolve(&nav, "dev", Some(CHAT), None, FileLayout::Float(RIGHT)).is_err());
}

#[test]
fn chat_splits_reject_unstarted_foreign_archived_or_ambiguous_sessions() {
    let dir = tempfile::tempdir().unwrap();
    let original = worktree(&dir);
    for change in [
        |nav: &mut Navigation| nav.sessions[1].agent_session_id = Some(String::new()),
        |nav: &mut Navigation| nav.sessions[1].is_archived = true,
        |nav: &mut Navigation| nav.sessions[1].server_id = None,
        |nav: &mut Navigation| nav.sessions[1].server_id = Some("peer".into()),
        |nav: &mut Navigation| nav.sessions[1].workspace_id = Some("other".into()),
        |nav: &mut Navigation| nav.sessions[1].project_id = "other".into(),
        |nav: &mut Navigation| nav.sessions.push(nav.sessions[1].clone()),
        |nav: &mut Navigation| nav.panes[0].resource_server_id = Some("peer".into()),
        |nav: &mut Navigation| nav.panes[0].provider_id = "external".into(),
        |nav: &mut Navigation| nav.panes[0].id = RIGHT.to_string().to_ascii_uppercase(),
        |nav: &mut Navigation| nav.panes[3].id = CHAT_PANE.simple().to_string(),
        |nav: &mut Navigation| {
            let mut duplicate = nav.panes[0].clone();
            duplicate.id = Uuid::from_u128(9).to_string();
            duplicate.resource_server_id = Some("peer".into());
            nav.panes.push(duplicate);
        },
    ] {
        let mut nav = original.clone();
        change(&mut nav);
        assert!(chat_split(&nav).is_err(), "{nav:?}");
    }
}

#[test]
fn both_modes_require_one_active_ordinary_local_workspace_and_project() {
    let dir = tempfile::tempdir().unwrap();
    let original = worktree(&dir);
    for change in [
        |nav: &mut Navigation| nav.workspaces[0].is_archived = true,
        |nav: &mut Navigation| nav.workspaces[0].server_id = "peer".into(),
        |nav: &mut Navigation| nav.workspaces.push(nav.workspaces[0].clone()),
        |nav: &mut Navigation| nav.projects[0].is_bot = true,
        |nav: &mut Navigation| nav.projects.push(nav.projects[0].clone()),
        |nav: &mut Navigation| nav.projects.clear(),
        |nav: &mut Navigation| nav.panes[2].resource_server_id = Some("peer".into()),
        |nav: &mut Navigation| nav.panes[2].pane_type = "markdown".into(),
        |nav: &mut Navigation| nav.panes[2].provider_id = "external".into(),
        |nav: &mut Navigation| nav.panes[2].resource_kind = Some("session".into()),
        |nav: &mut Navigation| nav.panes[2].id = RIGHT.simple().to_string(),
        |nav: &mut Navigation| nav.panes.push(nav.panes[2].clone()),
    ] {
        let mut nav = original.clone();
        change(&mut nav);
        assert!(chat_split(&nav).is_err(), "{nav:?}");
        assert!(file_split(&nav).is_err(), "{nav:?}");
    }
}

#[test]
fn scratch_files_on_either_side_require_owned_checkouts_and_regular_text_paths() {
    let dir = tempfile::tempdir().unwrap();
    let mut original = worktree(&dir);
    original.projects[0].is_scratch = true;
    let outside = dir.path().canonicalize().unwrap().join("outside.rs");
    fs::write(&outside, "private").unwrap();
    for (index, checkout) in [(1, 0), (2, 1)] {
        for change in [
            |nav: &mut Navigation, i: usize| nav.checkouts[i].server_id = Some("peer".into()),
            |nav: &mut Navigation, i: usize| nav.checkouts[i].project_id = Some("other".into()),
            |nav: &mut Navigation, i: usize| nav.checkouts[i].retired_at = Some("1".into()),
            |nav: &mut Navigation, i: usize| nav.checkouts.push(nav.checkouts[i].clone()),
        ] {
            let mut nav = original.clone();
            change(&mut nav, checkout);
            assert!(file_split(&nav).is_err(), "{nav:?}");
        }

        let mut nav = original.clone();
        nav.panes[index].resource_id = Some(outside.display().to_string());
        assert!(file_split(&nav).is_err());
        let path = original.panes[index].resource_id.as_ref().unwrap();
        assert!(file_split(&original).is_ok());
        fs::remove_file(path).unwrap();
        symlink(&outside, path).unwrap();
        assert!(file_split(&original).is_err());
        fs::remove_file(path).unwrap();
        fs::hard_link(&outside, path).unwrap();
        assert!(file_split(&original).is_err());
        fs::remove_file(path).unwrap();
        fs::write(path, "restored").unwrap();
    }
}
