use super::{Agents, Bots, Client, Navigation, Target, chat, client, sources, workspace};
use desktop_core::ConnectionId;
use serde_json::json;

fn home() -> Navigation {
    let mut bot = chat("root", "");
    bot.created_by_agent_id = None;
    bot.created_by_agent_machine_id = None;
    bot.workspace_id = Some("workspace".into());
    let mut side = chat("side", "");
    side.workspace_id = Some("WORKSPACE".into());
    Navigation {
        projects: vec![
            serde_json::from_value(json!({
                "id": "PROJECT", "name": "Bots", "isBot": true, "locations": []
            }))
            .unwrap(),
        ],
        sessions: vec![bot, side, chat("agent", "")],
        workspaces: vec![workspace("ROOT")],
        ..Default::default()
    }
}

fn family(client: &Client, nav: &Navigation, id: &str, roster: &[(ConnectionId, &str)]) -> Agents {
    let mut bots = Bots::default();
    bots.set(roster);
    sources::resolve(
        "desk",
        Some(id),
        Some(client.connection_id()),
        &[("desk", client, nav)],
        &bots,
    )
    .0
}

#[test]
fn bot_parent_can_open_but_does_not_expose_workspace_mutations() {
    let mut nav = home();
    let desk = client();
    let roster = [(desk.connection_id(), "ROOT")];
    for bots in [&[][..], &roster[..]] {
        let parent = family(&desk, &nav, "agent", bots).parent.unwrap();
        assert_eq!(parent.route.id, "root");
        assert_eq!(parent.route.target, Target::Unmanaged);
        assert_eq!(parent.title, "root");
    }
    nav.projects.clear();
    let parent = family(&desk, &nav, "side", &roster).parent.unwrap();
    assert_eq!(parent.route.target, Target::Unmanaged);
}

#[test]
fn only_the_bot_on_the_helpers_connection_authorizes_side_and_workspace_less_chats() {
    let (desk, other) = (client(), client());
    let nav = home();
    let load = |roster: &[(ConnectionId, &str)]| family(&desk, &nav, "root", roster);
    let mut agents = load(&[(desk.connection_id(), "ROOT")]);
    assert_eq!(agents.children.len(), 2);
    for (row, name) in agents.children.iter().zip(["agent", "side"]) {
        assert_eq!(row.title, name);
        assert_eq!(row.route.target, Target::Chat { can_archive: true });
        assert_eq!(row.route.client.connection_id(), desk.connection_id());
    }
    let side = agents.children[1].route.clone();
    agents.pending = Some(side.clone());
    assert!(agents.replace(load(&[(other.connection_id(), "root")])));
    assert!(agents.pending.is_none());
    assert!(agents.current(&side).is_none());
    assert!(
        agents
            .children
            .iter()
            .all(|row| row.route.target == Target::Unmanaged)
    );
    assert!(agents.replace(load(&[(desk.connection_id(), "root")])));
    assert!(agents.current(&side).is_none());
    let duplicate = [
        (desk.connection_id(), "root"),
        (desk.connection_id(), "ROOT"),
    ];
    assert!(agents.replace(load(&duplicate)));
    assert!(
        agents
            .children
            .iter()
            .all(|row| row.route.target == Target::Unmanaged)
    );
}

#[test]
fn a_helper_never_archives_the_bot_workspace_even_when_the_main_chat_changes() {
    let desk = client();
    let mut nav = home();
    let roster = [(desk.connection_id(), "root")];
    let load = |nav: &Navigation| family(&desk, nav, "root", &roster);
    let mut agents = load(&nav);
    let side = agents.children[1].route.clone();
    nav.workspaces[0].main_session_id = None;
    assert!(agents.replace(load(&nav)));
    assert!(agents.current(&side).is_none());
    assert_eq!(
        agents.children[0].route.target,
        Target::Chat { can_archive: true }
    );
    assert_eq!(
        agents.children[1].route.target,
        Target::Chat { can_archive: false }
    );
    nav.workspaces[0].main_session_id = Some("SIDE".into());
    assert!(agents.replace(load(&nav)));
    assert_eq!(agents.children[1].route.target, Target::Unmanaged);
    nav.projects.clear();
    assert_eq!(load(&nav).children[1].route.target, Target::Unmanaged);
}

#[test]
fn a_fork_with_its_own_workspace_needs_a_distinct_confirmed_bot_home() {
    let desk = client();
    let mut nav = home();
    let mut fork = chat("fork", "");
    fork.created_by_agent_id = None;
    fork.forked_from_agent_id = Some("root".into());
    fork.forked_from_agent_machine_id = Some("desk".into());
    fork.workspace_id = Some("other".into());
    let mut separate = workspace("FORK");
    separate.id = "other".into();
    separate.name = "Fork workspace".into();
    nav.sessions.push(fork);
    nav.workspaces.push(separate);
    let load = |nav: &Navigation| family(&desk, nav, "root", &[(desk.connection_id(), "ROOT")]);
    let mut agents = load(&nav);
    let row = agents
        .children
        .iter()
        .find(|a| a.route.id == "fork")
        .unwrap();
    let route = row.route.clone();
    assert_eq!(row.title, "Fork workspace");
    assert_eq!(route.target, Target::Workspace("other".into()));

    nav.workspaces[0].main_session_id = None;
    assert!(agents.replace(load(&nav)));
    assert!(agents.current(&route).is_none());
    let fork = agents
        .children
        .iter()
        .find(|a| a.route.id == "fork")
        .unwrap();
    assert_eq!(fork.route.target, Target::Unmanaged);
}
