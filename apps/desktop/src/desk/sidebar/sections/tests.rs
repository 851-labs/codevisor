use super::*;
use serde_json::json;

const SECTION: Uuid = Uuid::from_u128(1);

fn navigation() -> Navigation {
    let mut nav = Navigation::default();
    for id in ["live", "unassigned", "archived", "old", "also-archived"] {
        nav.workspaces.push(
            serde_json::from_value(json!({
                "id": id, "name": id, "handle": id, "projectId": "p",
                "serverId": "host", "isArchived": !matches!(id, "live" | "unassigned"), "createdAt": ""
            }))
            .unwrap(),
        );
    }
    nav
}

fn confirm(
    state: &mut ServerState,
    nav: &Navigation,
    id: &str,
    placement: Placement,
) -> Option<Id> {
    let workspace = placement.workspace(nav, id, || Tree::new(nav, state));
    apply_placement(state, workspace, placement)
}

fn sections() -> Sections {
    let stamp = json!({"wallMs": 1, "counter": 0});
    let mut entries = vec![json!({
        "key": format!("section:{SECTION}"), "timestamp": stamp,
        "value": {"name": "In progress", "position": "1111111111111"}
    })];
    for id in ["live", "archived", "also-archived", "absent"] {
        entries.push(json!({
            "key": format!("member:{id}"), "timestamp": stamp, "value": {"section": SECTION}
        }));
    }
    serde_json::from_value(json!({"entries": entries})).unwrap()
}

#[test]
fn cleanup_removes_only_confirmed_archived_memberships() {
    let changes = archived_memberships(&sections(), &navigation().workspaces, |_| true);
    let changes = serde_json::to_value(changes).unwrap();
    assert_eq!(
        changes,
        json!([
            {"entries": [{"key": "member:archived", "deleted": true, "value": null}]},
            {"entries": [{"key": "member:also-archived", "deleted": true, "value": null}]}
        ])
    );
}

#[test]
fn reveal_waits_only_for_the_first_section_order() {
    let mut state = SectionState {
        read: Some(Task::ready(())),
        ..Default::default()
    };
    assert!(state.awaiting_order());
    assert!(!SectionState::default().awaiting_order());
    state.ready = true;
    assert!(!state.awaiting_order());
}

#[test]
fn checked_membership_choices_do_not_request_a_commit() {
    let data = sections();
    for (id, section) in [("live", Some(SECTION)), ("unassigned", None)] {
        assert!(
            Placement::Assign(section)
                .changes(id, &data, || true)
                .is_none()
        );
    }
}

#[test]
fn genuine_assignments_write_membership_and_expand_the_destination() {
    let nav = navigation();
    let data = sections();
    for (id, section, target) in [
        ("live", None, Id::List),
        ("unassigned", Some(SECTION), Id::Custom(SECTION)),
    ] {
        let placement = Placement::Assign(section);
        let changes = placement.changes(id, &data, || true).unwrap();
        assert!(!changes.is_empty());
        let mut state = ServerState::default();
        let key = target.key();
        state.collapsed.insert(key.clone());
        assert_eq!(confirm(&mut state, &nav, id, placement), Some(target));
        assert!(!state.collapsed.contains(&key));
    }
}

#[test]
fn assigning_section_membership_never_changes_a_local_pin() {
    let nav = navigation();
    let mut state = ServerState::default();
    let key = Id::Custom(SECTION).key();
    state.pinned.insert("live".into());
    state.collapsed.insert(key.clone());
    assert_eq!(
        confirm(&mut state, &nav, "live", Placement::Assign(Some(SECTION))),
        None
    );
    assert!(state.pinned.contains("live"));
    assert!(state.collapsed.contains(&key));
    assert_eq!(
        confirm(&mut state, &nav, "live", Placement::Assign(None)),
        None
    );
    assert!(state.pinned.contains("live"));

    let drop = Placement::Drop(Id::Custom(SECTION));
    assert!(
        drop.changes("live", &sections(), || true)
            .unwrap()
            .is_empty()
    );
    assert_eq!(
        confirm(&mut state, &nav, "live", drop),
        Some(Id::Custom(SECTION))
    );
    assert!(!state.pinned.contains("live"));
    assert!(!state.collapsed.contains(&key));
}

#[test]
fn a_pinned_drop_requires_an_active_pinnable_row_even_when_the_row_is_a_visible_root() {
    let mut nav = navigation();
    for (id, ws) in [("parent", "archived"), ("child", "live")] {
        nav.sessions.push(
            serde_json::from_value(json!({
                "id": id, "title": id, "workspaceId": ws, "projectId": "p",
                "createdAt": "", "harnessId": "test"
            }))
            .unwrap(),
        );
    }
    nav.sessions[1].created_by_agent_id = Some("parent".into());
    nav.sessions[1].created_by_agent_machine_id = Some("host".into());
    let mut state = ServerState {
        selected: Some("live".into()),
        ..Default::default()
    };
    state.collapsed.insert(Id::Pinned.key());
    let pin = |state: &mut ServerState, nav: &Navigation, id: &str| {
        confirm(state, nav, id, Placement::Drop(Id::Pinned))
    };
    assert!(Tree::new(&nav, &state).is_root("host", "live"));
    assert_eq!(pin(&mut state, &nav, "archived"), None);
    assert_eq!(pin(&mut state, &nav, "live"), None);
    assert!(state.pinned.is_empty());
    assert!(state.collapsed.contains(&Id::Pinned.key()));

    nav.sessions[1].is_detached = true;
    assert_eq!(pin(&mut state, &nav, "live"), Some(Id::Pinned));
    assert!(state.pinned.contains("live"));
    assert!(!state.collapsed.contains(&Id::Pinned.key()));
}
