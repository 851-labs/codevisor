use crate::navigation::{AgentCheckout, Navigation};
use serde_json::json;

const CHILD: AgentCheckout<'static> = AgentCheckout {
    root: "/trees/fix",
    id: Some("branch"),
};

fn agent() -> Navigation {
    serde_json::from_value(json!({
        "eventCursor": 1, "workspaces": [], "panes": [],
        "projects": [{
            "id":"repo", "name":"Repo", "locations":[{"serverId":"owner","folderPath":"/main"}]
        }],
        "sessions": [{
            "id":"Child", "serverId":"owner", "projectId":"REPO", "title":"Fix", "harnessId":"codex",
            "createdAt":"", "worktreeName":"fix", "cwd":"/trees/fix", "checkoutId":"BRANCH",
            "createdByAgentId":"parent", "createdByAgentMachineId":"desktop"
        }],
        "checkouts": [{
            "id":"branch", "serverId":"owner", "projectId":"repo", "path":"/trees/fix", "worktreeName":"fix"
        }]
    })).unwrap()
}

fn side_chat() -> Navigation {
    let mut nav = agent();
    nav.sessions[0].created_by_agent_machine_id = Some("owner".into());
    nav.sessions[0].workspace_id = Some("shared".into());
    nav.workspaces.push(serde_json::from_value(json!({
        "id":"Shared", "serverId":"owner", "projectId":"repo", "name":"Parent", "handle":"parent",
        "isArchived":false, "createdAt":"", "mainSessionId":"parent",
        "defaultCheckoutId":"main", "rootDirectory":"/main"
    })).unwrap());
    nav.panes.push(
        serde_json::from_value(json!({
            "id":"tab", "workspaceId":"shared", "providerId":"codevisor", "paneType":"chat",
            "resourceKind":"session", "resourceId":"CHILD", "checkoutId":"branch",
            "title":"Fix", "revision":1, "createdAt":""
        }))
        .unwrap(),
    );
    nav.checkouts.push(
        serde_json::from_value(json!({
            "id":"main", "serverId":"owner", "projectId":"repo", "path":"/main"
        }))
        .unwrap(),
    );
    nav
}

fn resolve(nav: &Navigation) -> Option<AgentCheckout<'_>> {
    nav.agent_checkout("owner", "child")
}

#[test]
fn a_remote_agent_needs_neither_a_workspace_nor_a_cwd_with_an_explicit_checkout() {
    let mut nav = agent();
    nav.sessions[0].cwd = None;
    assert_eq!(resolve(&nav), Some(CHILD));
    assert_eq!(nav.agent_checkout("desktop", "child"), None);
    assert_eq!(nav.agent_checkout("Owner", "child"), None);
    assert_eq!(nav.agent_checkout("owner", "parent"), None);
}

#[test]
fn a_side_chat_never_inherits_the_workspace_default_or_project_folder() {
    let mut nav = side_chat();
    assert_eq!(resolve(&nav), Some(CHILD));
    nav.panes.clear();
    assert_eq!(resolve(&nav), Some(CHILD));
    nav.sessions[0].checkout_id = None;
    nav.sessions[0].cwd = None;
    assert_eq!(resolve(&nav), None);
}

#[test]
fn an_omitted_checkout_id_uses_the_unique_matching_checkout_then_the_verified_cwd() {
    let mut nav = agent();
    nav.sessions[0].checkout_id = None;
    assert_eq!(resolve(&nav), Some(CHILD));
    nav.checkouts.clear();
    assert_eq!(
        resolve(&nav),
        Some(AgentCheckout {
            root: "/trees/fix",
            id: None
        })
    );
    nav.sessions[0].server_id = None;
    assert_eq!(resolve(&nav), None);
}

#[test]
fn identical_paths_on_other_machines_neither_supply_nor_displace_a_local_checkout() {
    let mut nav = agent();
    nav.sessions[0].checkout_id = None;
    let mut other = nav.checkouts[0].clone();
    other.id = "other".into();
    other.server_id = Some("desktop".into());
    nav.checkouts.insert(0, other);
    assert_eq!(resolve(&nav), Some(CHILD));
    nav.checkouts.pop();
    assert_eq!(resolve(&nav), None);
}

#[test]
fn a_moved_project_checkout_cannot_override_the_session_cwd() {
    let mut nav = side_chat();
    let chat = &mut nav.sessions[0];
    chat.checkout_id = Some("main".into());
    chat.worktree_name = None;
    chat.cwd = Some("/main".into());
    nav.panes[0].checkout_id = Some("main".into());
    assert_eq!(
        resolve(&nav),
        Some(AgentCheckout {
            root: "/main",
            id: Some("main")
        })
    );
    nav.checkouts[1].path = "/new".into();
    nav.workspaces[0].root_directory = Some("/new".into());
    assert_eq!(resolve(&nav), None);
}

#[test]
fn a_retired_checkout_cannot_redirect_to_a_new_worktree_at_the_same_path() {
    let mut nav = agent();
    let mut replacement = nav.checkouts[0].clone();
    replacement.id = "replacement".into();
    nav.checkouts[0].retired_at = Some("yesterday".into());
    nav.checkouts.push(replacement);
    assert_eq!(resolve(&nav), None);
    nav.sessions[0].checkout_id = Some("replacement".into());
    assert_eq!(resolve(&nav).unwrap().id, Some("replacement"));
    nav.sessions[0].checkout_id = None;
    assert_eq!(resolve(&nav), None);
}

#[test]
fn stale_checkout_identity_cannot_be_repaired_by_an_alternative_path_or_id() {
    let rejected = |change: fn(&mut Navigation)| {
        let mut nav = agent();
        change(&mut nav);
        assert_eq!(resolve(&nav), None, "{nav:?}");
    };
    rejected(|nav| nav.sessions[0].checkout_id = Some("missing".into()));
    rejected(|nav| nav.sessions[0].checkout_id = Some(" ".into()));
    rejected(|nav| nav.checkouts.clear());
    rejected(|nav| nav.checkouts[0].server_id = Some("desktop".into()));
    rejected(|nav| nav.checkouts[0].project_id = Some("sibling".into()));
    rejected(|nav| nav.checkouts[0].server_id = None);
    rejected(|nav| nav.checkouts[0].project_id = None);
    rejected(|nav| nav.checkouts[0].path = "/trees/sibling".into());
    rejected(|nav| nav.checkouts[0].worktree_name = Some("sibling".into()));
    rejected(|nav| {
        let mut other = nav.checkouts[0].clone();
        other.id = "ambiguous".into();
        nav.checkouts.push(other);
    });
    rejected(|nav| {
        nav.sessions[0].checkout_id = None;
        nav.checkouts[0].path = "/trees/moved".into();
    });
    rejected(|nav| {
        nav.sessions[0].checkout_id = None;
        nav.checkouts[0].retired_at = Some("yesterday".into());
    });
}

#[test]
fn identity_checks_include_archived_and_case_variant_duplicates() {
    let rejected = |change: fn(&mut Navigation)| {
        let mut nav = side_chat();
        change(&mut nav);
        assert_eq!(resolve(&nav), None, "{nav:?}");
    };
    rejected(|nav| nav.sessions[0].is_archived = true);
    rejected(|nav| nav.sessions[0].is_detached = true);
    rejected(|nav| nav.projects.clear());
    rejected(|nav| nav.workspaces[0].is_archived = true);
    rejected(|nav| nav.workspaces[0].server_id = "desktop".into());
    rejected(|nav| nav.workspaces[0].project_id = "other".into());
    rejected(|nav| nav.workspaces.clear());
    rejected(|nav| nav.panes[0].resource_server_id = Some("desktop".into()));
    rejected(|nav| nav.panes[0].checkout_id = Some("main".into()));
    rejected(|nav| nav.panes[0].workspace_id = "other".into());
    rejected(|nav| nav.workspaces[0].default_checkout_id = Some("branch".into()));
    rejected(|nav| {
        let mut other = nav.sessions[0].clone();
        other.id = "CHILD".into();
        other.is_archived = true;
        nav.sessions.push(other);
    });
    rejected(|nav| nav.projects.push(nav.projects[0].clone()));
    rejected(|nav| nav.workspaces.push(nav.workspaces[0].clone()));
    rejected(|nav| nav.panes.push(nav.panes[0].clone()));
    rejected(|nav| {
        let mut other = nav.checkouts[0].clone();
        other.id = "Branch".into();
        other.path = "/trees/other".into();
        nav.checkouts.push(other);
    });
}

#[test]
fn reverse_workspace_mappings_cannot_hide_archival_or_conflicting_ownership() {
    let mut nav = side_chat();
    nav.sessions[0].workspace_id = None;
    assert_eq!(resolve(&nav), Some(CHILD));
    nav.workspaces[0].is_archived = true;
    assert_eq!(resolve(&nav), None);
    nav.panes.clear();
    nav.workspaces[0].main_session_id = Some("child".into());
    assert_eq!(resolve(&nav), None);
    nav.workspaces[0].is_archived = false;
    nav.sessions[0].workspace_id = Some("another".into());
    assert_eq!(resolve(&nav), None);
}

#[test]
fn paths_follow_the_owning_machine_and_cannot_traverse_into_a_sibling() {
    let mut nav = agent();
    nav.checkouts[0].path = r"C:\Trees\Fix".into();
    nav.sessions[0].cwd = Some("c:/trees/fix".into());
    assert_eq!(resolve(&nav).unwrap().root, r"C:\Trees\Fix");
    nav.checkouts[0].path = "/trees/Fix".into();
    nav.sessions[0].cwd = Some("/trees/fix".into());
    assert_eq!(resolve(&nav), None);
    for path in [
        "",
        "relative",
        "/a/../other",
        r"C:\a\..\other",
        "/bad\0path",
    ] {
        nav.checkouts[0].path = path.into();
        nav.sessions[0].cwd = Some(path.into());
        assert_eq!(resolve(&nav), None, "{path:?}");
    }
}
