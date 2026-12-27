use super::*;
use crate::layout::{
    Direction, Tree,
    runner::{RunnerContent, RunnerTabs},
};
use serde_json::json;

fn workspace() -> Navigation {
    serde_json::from_value(json!({
        "eventCursor": 10, "projects": [], "sessions": [],
        "workspaces": [{
            "id":"w", "projectId":"project", "serverId":"host", "name":"Work",
            "handle":"work", "isArchived":false, "createdAt":"start", "rootDirectory":"/main"
        }],
        "checkouts": [{"id":"side", "path":"/side", "projectId":"project", "serverId":"host"}],
        "panes": [
            {
                "id":"doc", "workspaceId":"w", "title":"Notes", "providerId":"codevisor",
                "paneType":"markdown", "resourceKind":"file", "resourceId":"notes.md",
                "checkoutId":"side", "revision":1, "createdAt":"first"
            },
            {
                "id":"chat", "workspaceId":"w", "title":"Chat", "providerId":"codevisor",
                "paneType":"chat", "resourceKind":"session", "resourceId":"main",
                "revision":1, "createdAt":"first"
            }
        ]
    }))
    .unwrap()
}

fn layout(ids: &[&str]) -> Layout {
    let mut layout = Layout::default();
    layout.reconcile(ids.iter().copied());
    layout
}

fn capture(nav: &Navigation, layout: &Layout, original: &Pane) -> Option<ClosedPane> {
    ClosedPane::record_deleted_file(nav, &nav.workspaces[0], layout, original)
}

#[test]
fn a_deleted_background_document_reopens_at_its_slot_with_the_latest_descriptor() {
    let mut nav = workspace();
    let original = nav.panes[0].clone();
    nav.panes[0].revision += 1;
    nav.panes[0].title = "Renamed".into();
    nav.panes[0].metadata = Some("{}".into());
    let mut layout = layout(&["doc", "chat"]);
    layout.select("chat");
    let closed = capture(&nav, &layout, &original).unwrap();
    let file = closed.deleted_file.as_ref().unwrap();
    let ws = &nav.workspaces[0];
    assert!(file.accepts_close(&closed.pane, ws, &nav));
    nav.panes.remove(0);
    layout.reconcile(["chat"]);
    assert_eq!(layout.focus, "chat");
    assert_eq!(
        file.target(&closed.pane, ws, &layout, &nav),
        Some(Target::Create)
    );
    assert_eq!(
        closed.tab().body(),
        json!({
            "providerId":"codevisor", "paneType":"markdown", "title":"Renamed",
            "resourceKind":"file", "resourceId":"notes.md", "checkoutId":"side", "metadata":"{}"
        })
    );
    layout.reconcile(["chat", "new"]);
    closed.place(&mut layout, "new");
    assert_eq!(layout.tabs[0], Tree::Leaf("new".into()));
    assert_eq!(layout.focus, "chat");
}

#[test]
fn a_deleted_runner_file_keeps_its_path_when_the_active_split_closes() {
    let mut nav = workspace();
    nav.panes.remove(0);
    let mut tabs = RunnerTabs::default();
    let id = "af1d3009-b4f7-48ee-a470-657f219085c8";
    let content = RunnerContent::File("/main/source.rs".into());
    let pane = tabs
        .write("host", &mut nav, "w", id, content, None)
        .unwrap();
    let mut split = layout(&["chat", id]);
    split.group(id, "chat", Direction::Right);
    split.select(id);
    let closed = capture(&nav, &split, &pane).unwrap();
    assert!(tabs.remove(&mut nav, &pane));
    split.reconcile(["chat"]);
    assert_eq!(split.focus, "chat");
    assert_eq!(
        closed.tab().body(),
        json!({
            "providerId":"codevisor", "paneType":"file", "title":"source.rs",
            "resourceKind":"file", "resourceId":"/main/source.rs"
        })
    );
}

#[test]
fn overlapping_manual_and_automatic_closes_remember_one_pane_in_either_reply_order() {
    let nav = workspace();
    let layout = layout(&["doc", "chat"]);
    let doc = &nav.panes[0];
    for manual_first in [true, false] {
        let automatic = capture(&nav, &layout, doc).unwrap();
        let manual = ClosedPane::record(doc, &layout).unwrap();
        let replies = if manual_first {
            [manual, automatic]
        } else {
            [automatic, manual]
        };
        let mut history = Vec::new();
        for closed in replies {
            closed.remember(&mut history);
        }
        assert_eq!(history.len(), 1);
        assert_eq!(history[0].pane.id, "doc");
    }
}

#[test]
fn only_another_live_supported_leaf_in_this_workspace_allows_a_deletion_close() {
    let mut nav = workspace();
    let doc = nav.panes[0].clone();
    assert!(capture(&nav, &layout(&["doc"]), &doc).is_none());
    assert!(capture(&nav, &layout(&["chat"]), &doc).is_none());
    let mut split = layout(&["chat", "doc"]);
    split.group("doc", "chat", Direction::Right);
    split.select("doc");
    assert!(capture(&nav, &split, &doc).is_some());
    nav.panes[1].workspace_id = "other".into();
    assert!(capture(&nav, &split, &doc).is_none());
    nav.panes[1].workspace_id = "w".into();
    nav.panes[1].pane_type = "unsupported".into();
    assert!(capture(&nav, &split, &doc).is_none());
    nav.panes.pop();
    assert!(capture(&nav, &split, &doc).is_none());
}

#[test]
fn stale_deletions_cannot_close_a_replacement_or_another_checkout() {
    let layout = layout(&["doc", "chat"]);
    let nav = workspace();
    let original = nav.panes[0].clone();
    let closed = capture(&nav, &layout, &original).unwrap();
    let file = closed.deleted_file.as_ref().unwrap();
    let changes: &[fn(&mut Navigation)] = &[
        |nav| nav.panes[0].resource_id = Some("next.md".into()),
        |nav| nav.panes[0].created_at = "replacement".into(),
        |nav| nav.panes[0].checkout_id = None,
        |nav| nav.panes[0].workspace_id = "other".into(),
        |nav| nav.panes[0].revision = 0,
        |nav| nav.panes[0].resource_server_id = Some("peer".into()),
        |nav| nav.panes.push(nav.panes[0].clone()),
    ];
    for change in changes {
        let mut changed = nav.clone();
        change(&mut changed);
        assert!(capture(&changed, &layout, &original).is_none());
        assert!(!file.accepts_close(&closed.pane, &changed.workspaces[0], &changed));
    }
}

#[test]
fn a_server_deletion_can_arrive_before_the_reply_but_cannot_outlive_its_workspace_or_checkout() {
    let mut nav = workspace();
    let layout = layout(&["doc", "chat"]);
    let closed = capture(&nav, &layout, &nav.panes[0]).unwrap();
    let file = closed.deleted_file.as_ref().unwrap();
    let accepts = |nav: &Navigation| file.accepts_close(&closed.pane, &nav.workspaces[0], nav);
    let mut removed_locally = nav.clone();
    removed_locally.panes.remove(0);
    assert!(!accepts(&removed_locally));
    nav.apply(
        serde_json::from_value(json!({
            "eventCursor":11, "projects":[], "sessions":[], "workspaces":[], "checkouts":[],
            "panes":[], "deleted":[{"table":"workspace_panes", "id":"doc"}]
        }))
        .unwrap(),
    );
    assert!(nav.pane("doc").is_none());
    assert!(accepts(&nav));
    let changes: &[fn(&mut Navigation)] = &[
        |nav| nav.workspaces[0].is_archived = true,
        |nav| nav.workspaces[0].created_at = "replacement".into(),
        |nav| nav.workspaces[0].project_id = "other".into(),
        |nav| nav.checkouts[0].path = "/moved".into(),
        |nav| nav.checkouts[0].retired_at = Some("later".into()),
    ];
    for change in changes {
        let mut changed = nav.clone();
        change(&mut changed);
        assert!(!accepts(&changed));
        assert_eq!(
            file.target(&closed.pane, &changed.workspaces[0], &layout, &changed),
            None
        );
    }
}

#[test]
fn reopening_cannot_replace_a_live_file_owned_by_a_different_checkout() {
    let mut nav = workspace();
    let closed = capture(&nav, &layout(&["doc", "chat"]), &nav.panes[0]).unwrap();
    let file = closed.deleted_file.as_ref().unwrap();
    let live = layout(&["chat", "reopened"]);
    let target = |nav: &Navigation| file.target(&closed.pane, &nav.workspaces[0], &live, nav);
    nav.panes[0].id = "reopened".into();
    assert_eq!(target(&nav), Some(Target::Select("reopened".into())));
    assert!(closed.accepts(&nav.panes[0], "host"));
    nav.panes[0].checkout_id = None;
    assert_eq!(target(&nav), None);
    assert!(!closed.accepts(&nav.panes[0], "host"));
    nav.panes[0].checkout_id = Some("side".into());
    nav.panes[0].resource_id = Some("other.md".into());
    assert!(!closed.accepts(&nav.panes[0], "host"));
}
