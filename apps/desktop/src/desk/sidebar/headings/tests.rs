use super::*;
use crate::{
    desk::SidebarSymbols,
    profile::sidebar::{
        Owner, Route,
        projects::{Fleet, Scope},
        workspaces::Offer,
    },
};
use desktop_account::{MachineAccess, MachineLabel};
use desktop_core::{Client, navigation::Machine};
use serde_json::json;

fn client() -> Client {
    Client::new("http://127.0.0.1:3000", None).unwrap()
}

fn connection() -> ConnectionId {
    client().connection_id()
}

fn label(server: &str, icon: &str) -> MachineLabel {
    MachineLabel {
        server: Some(server.into()),
        name: "Same name".into(),
        icon: Some(icon.into()),
    }
}

#[test]
fn live_machine_symbols_require_the_verified_installation_and_current_connection() {
    let machine: Machine = serde_json::from_value(json!({
        "id":"local", "machineId":"installation", "name":"Same name",
        "version":"dev", "platform":"darwin", "icon":"macmini"
    }))
    .unwrap();
    let owner = Owner::new(&machine, Route::Development);
    let client = client();
    let current = Some(client.connection_id());
    let access = MachineAccess {
        local_device_id: Some("device".into()),
        labels: [
            ("device".into(), label("local", "macstudio")),
            ("other".into(), label("peer", "server.rack")),
        ]
        .into(),
        ..Default::default()
    };
    let scope = Scope::verified("scope", &owner, "device", &access).unwrap();
    let fleet = Fleet {
        account: "scope",
        access: &access,
        online: vec![(scope, (machine.clone(), client.clone()))],
    };
    let fallback = Symbol::System("desktopcomputer", IconName::Monitor);
    assert_eq!(
        SidebarSymbols::new(&fleet, &[]).symbol(&owner, current),
        fallback
    );
    let direct = SidebarSymbols::default();
    assert_eq!(direct.live(&owner, &machine, &client, false), fallback);
    client.bind_local(&machine).unwrap();
    assert_eq!(
        direct.live(&owner, &machine, &client, false),
        Symbol::System("macmini", IconName::HardDrive)
    );
    let symbols = SidebarSymbols::new(&fleet, &[]);
    assert_eq!(
        symbols.live(&owner, &machine, &client, true),
        Symbol::System("macstudio", IconName::HardDrive)
    );
    assert_eq!(
        symbols.live(&owner, &machine, &client, false),
        Symbol::System("macmini", IconName::HardDrive)
    );
    assert_eq!(
        symbols.symbol(&owner, current),
        Symbol::System("macstudio", IconName::HardDrive)
    );
    assert_eq!(symbols.symbol(&owner, Some(connection())), fallback);
    let replacement = Machine {
        machine_id: Some("replacement".into()),
        ..machine
    };
    assert_eq!(symbols.live(&owner, &replacement, &client, true), fallback);
    assert_eq!(
        symbols.symbol(&Owner::new(&replacement, Route::Development), current),
        fallback
    );
}

#[test]
fn saved_machine_symbols_follow_the_exact_offer_and_clear_on_missing_or_conflicting_metadata() {
    let offer = Offer::archive_fixture("ws", "2026-04-02");
    let owner = offer.owner();
    let resolve = |access: &MachineAccess| {
        let fleet = Fleet {
            account: "scope",
            access,
            online: Vec::new(),
        };
        SidebarSymbols::new(&fleet, std::slice::from_ref(&offer))
    };
    let mut access = MachineAccess {
        verified_keys: [("peer".into(), "key".into())].into(),
        labels: [("peer".into(), label("server", "cloud.fill"))].into(),
        ..Default::default()
    };
    let fallback = Symbol::System("desktopcomputer", IconName::Monitor);
    let symbols = resolve(&access);
    assert_eq!(
        symbols.symbol(owner, None),
        Symbol::System("cloud", IconName::Cloud)
    );
    assert_eq!(symbols.symbol(owner, Some(connection())), fallback);
    access.labels.insert("other".into(), label("SERVER", "pc"));
    assert_eq!(resolve(&access).symbol(owner, None), fallback);
    access.labels.remove("other");
    for (server, icon) in [("Server", "pc"), ("server", "unknown.symbol")] {
        access.labels.insert("peer".into(), label(server, icon));
        assert_eq!(resolve(&access).symbol(owner, None), fallback);
    }
    access.labels.clear();
    assert_eq!(resolve(&access).symbol(owner, None), fallback);
    access.labels.insert("other".into(), label("server", "pc"));
    assert_eq!(resolve(&access).symbol(owner, None), fallback);
}

fn workspace(machine: &str, project: &str) -> Workspace {
    serde_json::from_value(json!({
        "id": format!("{machine}-{project}"), "name": "Chat", "handle": "chat",
        "serverId": machine, "projectId": project, "isArchived": false, "createdAt": ""
    }))
    .unwrap()
}

fn project(machine: &str, id: &str) -> Project {
    serde_json::from_value(json!({
        "id": id, "name": "Example", "repoKey": "example", "defaultRunLocation": "newWorktree",
        "locations": [{"serverId": machine, "folderPath": "/project"}]
    }))
    .unwrap()
}

fn group(id: Id, roots: Vec<&Workspace>) -> Group<'_> {
    Group {
        id,
        title: "Example".into(),
        sandbox: None,
        roots,
        saved: Vec::new(),
        closed: true,
        more: false,
    }
}

#[test]
fn repository_chat_prefers_the_composers_machine_and_uses_the_members_actual_project() {
    let peer = workspace("peer", "remote");
    let host = workspace("host", "LOCAL");
    let group = group(Id::Project("repo|example".into()), vec![&peer, &host]);
    let local = Navigation {
        projects: vec![project("host", "other"), project("host", "local")],
        ..Default::default()
    };
    let remote = Navigation {
        projects: vec![project("peer", "remote")],
        ..Default::default()
    };
    let (local_connection, remote_connection) = (connection(), connection());
    let resolve = |preferred| {
        NewChatTarget::resolve(
            &group,
            preferred,
            &ProjectPreferences::default(),
            |id| match id {
                "host" => Some((local_connection, &local)),
                "peer" => Some((remote_connection, &remote)),
                _ => None,
            },
        )
        .unwrap()
    };

    let chat = resolve("host");
    assert_eq!(chat.machine, "host");
    assert_eq!(chat.connection, local_connection);
    let selected = chat.project.as_ref().unwrap();
    assert_eq!(selected.id, "local");
    assert!(selected.new_worktree);

    let fallback = resolve("unlisted");
    assert_eq!(fallback.machine, "peer");
    assert_eq!(fallback.connection, remote_connection);
    assert_eq!(fallback.project.as_ref().unwrap().id, "remote");
    assert!(chat.revalidate(Some(fallback)).is_none());
}

#[test]
fn a_folder_without_a_repository_stays_on_its_workspace_machine() {
    let root = workspace("peer", "folder");
    let group = group(Id::Project("folder".into()), vec![&root]);
    let folder = |server| Navigation {
        projects: vec![Project {
            repo_key: None,
            ..project(server, "folder")
        }],
        ..Default::default()
    };
    let local = folder("host");
    let remote = folder("peer");
    let (host, peer) = (connection(), connection());
    let resolve = |connected| {
        NewChatTarget::resolve(
            &group,
            "host",
            &ProjectPreferences::default(),
            |id| match id {
                "peer" if connected => Some((peer, &remote)),
                "host" => Some((host, &local)),
                _ => None,
            },
        )
    };

    let chat = resolve(true).unwrap();
    assert_eq!(chat.connection, peer);
    assert_eq!(chat.project.unwrap().id, "folder");
    assert!(resolve(false).is_none());
}

#[test]
fn a_repository_key_cannot_replace_a_missing_ambiguous_or_unavailable_member() {
    let root = workspace("host", "p");
    let group = group(Id::Project("repo|example".into()), vec![&root]);
    let connection = connection();
    let resolve = |projects| {
        let nav = Navigation {
            projects,
            ..Default::default()
        };
        NewChatTarget::resolve(&group, "host", &ProjectPreferences::default(), |_| {
            Some((connection, &nav))
        })
    };
    let valid = project("host", "p");
    assert!(resolve(vec![valid.clone()]).is_some());
    let mut missing_folder = valid.clone();
    missing_folder.locations[0].folder_path = " ".into();
    for projects in [
        vec![project("host", "q")],
        vec![project("host", "repo|example")],
        vec![project("peer", "p")],
        vec![valid.clone(), project("host", "P")],
        vec![missing_folder],
        vec![Project {
            is_bot: true,
            ..valid.clone()
        }],
        vec![Project {
            is_scratch: true,
            ..valid.clone()
        }],
        vec![Project {
            repo_key: Some("other".into()),
            ..valid
        }],
    ] {
        assert!(resolve(projects).is_none());
    }
}

#[test]
fn a_menu_tracks_the_original_checkout_but_uses_updated_project_settings() {
    let root = workspace("host", "p");
    let next = workspace("host", "q");
    let connection = connection();
    let resolve = |root, project| {
        let group = group(Id::Project("repo|example".into()), vec![root]);
        let nav = Navigation {
            projects: vec![project],
            ..Default::default()
        };
        NewChatTarget::resolve(&group, "host", &ProjectPreferences::default(), |_| {
            Some((connection, &nav))
        })
    };
    let original = resolve(&root, project("host", "p")).unwrap();
    let mut renamed = project("host", "p");
    renamed.name = "Renamed".into();
    renamed.default_run_location = Some("projectDirectory".into());
    let chat = original.revalidate(resolve(&root, renamed)).unwrap();
    let selection = chat.project.unwrap();
    assert_eq!(selection.name, "Renamed");
    assert!(!selection.new_worktree);
    let replacement = resolve(&next, project("host", "q")).unwrap();
    assert!(original.revalidate(Some(replacement)).is_none());
}

#[test]
fn machine_chat_requires_a_live_route_and_never_inherits_the_first_project() {
    let root = workspace("peer", "project");
    let group = group(Id::Machine("peer".into()), vec![&root]);
    let nav = Navigation::default();
    let resolve = |route: Option<ConnectionId>| {
        NewChatTarget::resolve(&group, "host", &ProjectPreferences::default(), |id| {
            (id == "peer").then_some((route?, &nav))
        })
    };
    let first = connection();
    let chat = resolve(Some(first)).unwrap();
    assert_eq!(chat.machine, "peer");
    assert!(chat.project.is_none());
    assert!(chat.revalidate(resolve(Some(first))).is_some());
    assert!(chat.revalidate(resolve(None)).is_none());
    let replacement = resolve(Some(connection())).unwrap();
    assert!(chat.revalidate(Some(replacement)).is_none());
}

#[test]
fn a_checkout_without_open_workspaces_still_receives_its_repository_shortcut() {
    let peer = workspace("peer", "remote");
    let group = group(Id::Project("repo|example".into()), vec![&peer]);
    let host = Navigation {
        projects: vec![project("host", "local")],
        ..Default::default()
    };
    let local = connection();
    let chat = NewChatTarget::resolve(&group, "host", &ProjectPreferences::default(), |id| {
        (id == "host").then_some((local, &host))
    })
    .unwrap();
    assert_eq!(chat.connection, local);
    assert_eq!(chat.project.unwrap().id, "local");
}

#[test]
fn a_sandbox_heading_rechecks_the_owner_and_profile_before_starting_a_chat() {
    let owner = connection();
    let group = desktop_machines::SandboxGroup {
        profile_id: "profile".into(),
        name: "Development".into(),
        provider: "tart".into(),
        owner_device_id: "device".into(),
        owner: Some(owner),
        host_machine_id: Some("host".into()),
        account_id: Some("account".into()),
    };
    let target = |group| NewChatTarget {
        connection: owner,
        machine: "host".into(),
        project: None,
        sandbox: Some(Box::new(group)),
    };
    let original = target(group.clone());
    assert!(original.revalidate(Some(target(group.clone()))).is_some());
    assert!(original.revalidate(None).is_none());
    for changed in [
        desktop_machines::SandboxGroup {
            owner: Some(connection()),
            ..group.clone()
        },
        desktop_machines::SandboxGroup {
            host_machine_id: Some("peer".into()),
            ..group.clone()
        },
        desktop_machines::SandboxGroup {
            account_id: None,
            ..group.clone()
        },
        desktop_machines::SandboxGroup {
            profile_id: "replacement".into(),
            ..group
        },
    ] {
        assert!(original.revalidate(Some(target(changed))).is_none());
    }
}
