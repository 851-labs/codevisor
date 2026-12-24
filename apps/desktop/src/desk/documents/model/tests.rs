use super::*;
use crate::layout::{Direction, Layout};
use serde_json::json;

fn file(id: &str, path: &str) -> Pane {
    serde_json::from_value(json!({
        "id":id,"title":"Example","workspaceId":"ws","resourceKind":"file","resourceId":path,
        "providerId":"codevisor","paneType":"file","revision":4,"createdAt":""
    }))
    .unwrap()
}

fn fixture() -> (Navigation, ServerState) {
    let mut nav = Navigation::default();
    nav.workspaces.push(
        serde_json::from_value(json!({
            "id":"ws","projectId":"p","name":"Workspace","serverId":"host","isArchived":false,
            "handle":"test","createdAt":"","rootDirectory":"/work"
        }))
        .unwrap(),
    );
    let mut plugin = file("plug", "/work/plugin");
    plugin.provider_id = "plugin:sample".into();
    nav.panes = vec![
        file("pinned", "/work/main.rs"),
        file("slot", "/work/old.rs"),
        file("picker", "/work"),
        plugin,
    ];
    let mut state = ServerState::default();
    let mut layout = Layout::default();
    layout.reconcile(nav.panes.iter().map(|p| p.id.as_str()));
    layout.select("slot");
    state.layouts.insert("ws".into(), layout);
    state.previews.insert(
        "ws".into(),
        Preview {
            pane: "slot".into(),
            path: "/work/old.rs".into(),
        },
    );
    (nav, state)
}

#[test]
fn preview_reuses_a_single_slot_and_promoting_the_document_protects_it_from_later_clicks() {
    let (nav, mut state) = fixture();
    assert_eq!(
        plan(&nav, &state, "ws", "/work/main.rs", &Mode::Preview, None),
        Plan::Select("pinned")
    );
    assert_eq!(
        plan(&nav, &state, "ws", "/work/new.rs", &Mode::Preview, None),
        Plan::Retarget(nav.pane("slot").unwrap())
    );
    assert_eq!(
        plan(&nav, &state, "ws", "/work/old.rs", &Mode::Keep, None),
        Plan::Select("slot")
    );
    assert!(!state.pin("ws", "pinned"));
    assert!(state.pin("ws", "slot"));
    assert_eq!(
        plan(&nav, &state, "ws", "/work/new.rs", &Mode::Preview, None),
        Plan::Create(None)
    );
}

#[test]
fn a_remote_replacement_or_a_split_cannot_be_overwritten_by_a_preview() {
    let (mut nav, mut state) = fixture();
    let original = nav.panes[1].clone();
    nav.panes[1].resource_id = Some("/work/another.txt".into());
    assert_eq!(
        plan(&nav, &state, "ws", "/work/new.rs", &Mode::Preview, None),
        Plan::Create(None)
    );
    nav.panes[1] = original;
    state
        .layouts
        .get_mut("ws")
        .unwrap()
        .group("pinned", "slot", Direction::Right);
    assert_eq!(
        plan(&nav, &state, "ws", "/work/new.rs", &Mode::Preview, None),
        Plan::Create(None)
    );
}

#[test]
fn picker_navigation_targets_its_own_pane_and_does_not_adopt_foreign_tabs() {
    let (mut nav, state) = fixture();
    let open = Mode::Navigate("picker".into());
    assert_eq!(
        plan(&nav, &state, "ws", "/work/plugin", &open, None),
        Plan::Retarget(nav.pane("picker").unwrap())
    );
    assert_eq!(
        plan(&nav, &state, "ws", "/work/main.rs", &open, None),
        Plan::Select("pinned")
    );
    nav.panes[2].workspace_id = "other".into();
    assert_eq!(
        plan(&nav, &state, "ws", "/work/main.rs", &open, None),
        Plan::Ignore
    );
    nav.workspaces[0].is_archived = true;
    assert_eq!(
        plan(&nav, &state, "ws", "/work/a", &Mode::Keep, None),
        Plan::Ignore
    );
}

#[test]
fn opening_an_editor_link_selects_a_legacy_markdown_or_relative_path_and_handles_windows() {
    let (mut nav, state) = fixture();
    nav.panes[0].resource_id = Some("docs/test.md".into());
    nav.panes[0].pane_type = "markdown".into();
    let reveal = Mode::Reveal {
        line: Some(31),
        rendered: false,
    };
    assert_eq!(
        plan(&nav, &state, "ws", "/work/docs/test.md", &reveal, None),
        Plan::Select("pinned")
    );
    nav.panes[0].resource_id = Some(r"C:\Work\docs\a.md".into());
    assert_eq!(
        plan(&nav, &state, "ws", "c:/work/docs/A.MD", &reveal, None),
        Plan::Select("pinned")
    );
    assert_eq!(
        plan(&nav, &state, "ws", "/work/OLD.rs", &reveal, None),
        Plan::Create(None)
    );
}

#[test]
fn clicks_while_opening_coalesce_only_queued_previews_and_keep_rename_order() {
    let mut queue = Queue::default();
    let (nav, _) = fixture();
    let checkout = Checkout::workspace(&nav, &nav.workspaces[0]).unwrap();
    let request = |name: &str, mode| Request::Open {
        path: name.into(),
        mode,
        checkout: checkout.clone(),
    };
    let rename = Request::Rename {
        from: "a".into(),
        to: "c".into(),
    };
    assert!(queue.enqueue("ws", request("a", Mode::Preview)));
    assert!(queue.enqueue("second", request("z", Mode::Keep)));
    assert!(!queue.enqueue("ws", request("b", Mode::Preview)));
    assert!(!queue.enqueue("ws", request("c", Mode::Keep)));
    assert!(!queue.enqueue("ws", rename.clone()));
    assert!(!queue.enqueue("ws", request("d", Mode::Preview)));
    for expected in [
        request("a", Mode::Preview),
        request("c", Mode::Keep),
        rename,
        request("d", Mode::Preview),
    ] {
        assert_eq!(queue.first("ws"), Some(&expected));
        assert_eq!(
            queue.newer_open("ws"),
            expected != request("d", Mode::Preview)
        );
        queue.finish("ws");
    }
    assert_eq!(queue.first("ws"), None);
    assert_eq!(queue.first("second"), Some(&request("z", Mode::Keep)));
}

#[test]
fn late_acknowledgements_never_undo_another_clients_edit_or_resurrect_a_closed_tab() {
    let (mut nav, _) = fixture();
    let original = nav.panes[1].clone();
    let mut next = file("slot", "/work/new.rs");
    next.revision = original.revision + 1;
    nav.panes[1].revision = next.revision + 1;
    assert!(!apply_write(&mut nav, Some(&original), next.clone()));
    assert_eq!(nav.panes[1].resource_id, original.resource_id);
    nav.panes.remove(1);
    assert!(!apply_write(&mut nav, Some(&original), next.clone()));
    assert!(apply_write(&mut nav, None, next.clone()));
    assert!(apply_write(&mut nav, Some(&original), next));
    assert_eq!(nav.panes.iter().filter(|p| p.id == "slot").count(), 1);
}

#[test]
fn a_preview_link_survives_profile_reload_and_only_applies_to_its_original_resource() {
    let (nav, state) = fixture();
    let bytes = serde_json::to_vec(&state).unwrap();
    let restored: ServerState = serde_json::from_slice(&bytes).unwrap();
    let preview = restored.preview("ws").unwrap();
    assert!(preview.matches(&nav, "ws"));
    assert!(!preview.matches(&nav, "other"));
}

#[test]
fn only_current_files_in_the_same_pane_and_checkout_reuse_their_editor_session() {
    use super::super::retarget;
    let original = file("preview", "a.md");
    let next = file("preview", "b.md");
    assert_eq!(retarget(&original, &next), Some("b.md"));
    assert_eq!(retarget(&next, &original), Some("a.md"));
    assert_eq!(retarget(&original, &original), None);
    for change in [
        |p: &mut Pane| p.id = "another".into(),
        |p: &mut Pane| p.provider_id = "plugin".into(),
        |p: &mut Pane| p.workspace_id = "peer".into(),
        |p: &mut Pane| p.resource_server_id = Some("other".into()),
        |p: &mut Pane| p.checkout_id = Some("branch".into()),
        |p: &mut Pane| p.revision -= 1,
    ] {
        let mut invalid = next.clone();
        change(&mut invalid);
        assert_eq!(retarget(&original, &invalid), None);
    }
}

#[test]
fn existing_files_and_preview_slots_only_match_their_own_checkout() {
    let (mut nav, state) = fixture();
    nav.panes
        .iter_mut()
        .for_each(|p| p.checkout_id = Some("main".into()));
    let plan_for =
        |path: &str, owner: &str| plan(&nav, &state, "ws", path, &Mode::Preview, Some(owner));
    assert_eq!(plan_for("/work/old.rs", "main"), Plan::Select("slot"));
    assert_eq!(plan_for("/work/old.rs", "side"), Plan::Create(None));
    assert_eq!(
        plan_for("/work/new.rs", "main"),
        Plan::Retarget(nav.pane("slot").unwrap())
    );
    assert_eq!(plan_for("/work/new.rs", "side"), Plan::Create(None));
    assert_eq!(
        plan(
            &nav,
            &state,
            "ws",
            "/work/a",
            &Mode::Navigate("picker".into()),
            Some("side")
        ),
        Plan::Ignore
    );
}
