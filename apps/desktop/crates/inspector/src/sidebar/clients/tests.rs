use super::{ChildAgentEvent, Client, InspectorClients, InspectorEvent, RoutedEvent, Scope};
use crate::WorkspaceChange;

fn client() -> Client {
    Client::new("http://127.0.0.1:9101", None).unwrap()
}

#[test]
fn presenting_an_agent_on_the_workspace_connection_changes_how_tree_actions_open() {
    let workspace = client();
    let default = InspectorClients::new(workspace.clone(), client());
    let agent = default.clone().with_files(workspace.clone());
    assert_eq!(default.files().connection_id(), workspace.connection_id());
    assert_eq!(
        default.tree_key("ws", "/repo"),
        agent.tree_key("ws", "/repo")
    );

    for event in [
        InspectorEvent::OpenFile("/repo/file".into()),
        InspectorEvent::OpenDiff("/repo/file".into()),
        InspectorEvent::Insert("file".into()),
    ] {
        assert_eq!(
            default.route_event(Scope::Files, event.clone()),
            Some(RoutedEvent::Workspace(event.clone()))
        );
        assert_eq!(
            agent.route_event(Scope::Files, event.clone()),
            Some(RoutedEvent::Agent(ChildAgentEvent {
                connection: workspace.connection_id(),
                event,
            }))
        );
    }
}

#[test]
fn a_peer_tree_does_not_redirect_workspace_changes_or_chat_actions() {
    let workspace = client();
    let chat = client();
    let files = client();
    let clients = InspectorClients::new(workspace.clone(), chat.clone()).with_files(files.clone());
    assert_eq!(clients.files().connection_id(), files.connection_id());
    assert_eq!(
        clients.client(&Scope::Workspace).unwrap().connection_id(),
        workspace.connection_id()
    );

    let changes = InspectorEvent::Changes(WorkspaceChange::Diff("file".into()));
    assert_eq!(
        clients.route_event(Scope::Workspace, changes.clone()),
        Some(RoutedEvent::Workspace(changes))
    );
    let event = InspectorEvent::OpenFile("/repo/file".into());
    for (scope, owner) in [(Scope::Files, files), (Scope::Chat, chat)] {
        assert_eq!(
            clients.route_event(scope, event.clone()),
            Some(RoutedEvent::Agent(ChildAgentEvent {
                connection: owner.connection_id(),
                event: event.clone(),
            }))
        );
    }
}

#[test]
fn workspace_git_never_uses_an_agent_root_and_missing_files_cannot_reuse_a_tree() {
    let workspace = client();
    let default = InspectorClients::from(workspace.clone());
    assert_eq!(default.workspace_cwd("/repo"), "/repo");
    for owner in [workspace, client()] {
        let agent = default.clone().with_files(owner);
        assert_eq!(agent.workspace_cwd("/agent"), "");
        let agent = agent.with_workspace_cwd("/repo".into());
        assert_eq!(agent.workspace_cwd("/agent"), "/repo");
        assert_eq!(agent.workspace_cwd(""), "/repo");
        assert!(agent.tree_key("ws", "").is_none());
    }
}

#[test]
fn compact_trees_survive_chat_changes_but_never_cross_checkouts_or_reconnections() {
    let workspace = client();
    let files = client();
    let old = InspectorClients::from(workspace.clone()).with_files(files.clone());
    let key = old.tree_key("ws", "/repo").unwrap();
    let next = InspectorClients::new(workspace, client()).with_files(files.clone());
    assert_eq!(next.tree_key("ws", "/repo").as_ref(), Some(&key));
    assert_ne!(next.tree_key("ws", "/other").as_ref(), Some(&key));
    assert_ne!(next.tree_key("other", "/repo").as_ref(), Some(&key));

    let reconnected = next.with_files(client());
    assert_ne!(reconnected.tree_key("ws", "/repo").as_ref(), Some(&key));
    let moved = InspectorClients::from(client()).with_files(files);
    assert_ne!(moved.tree_key("ws", "/repo").as_ref(), Some(&key));
}
