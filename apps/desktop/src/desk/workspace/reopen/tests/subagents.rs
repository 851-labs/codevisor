use super::super::subagent::Saved;
use super::*;
use crate::profile::ServerState;
use desktop_core::Client;

const VIEWER: &str = "3b6451a7-abbf-417e-9b95-b993c49df361";
const FOLLOWUP: &str = "53543174-94ee-4039-a9b9-4edb4bf6cc34";

fn connection() -> ConnectionId {
    Client::new("http://127.0.0.1", None)
        .unwrap()
        .connection_id()
}

struct Viewer {
    state: ServerState,
    nav: Navigation,
    connection: ConnectionId,
    saved: Saved,
}

impl Viewer {
    fn new(server: Option<&str>) -> Self {
        let mut nav = host();
        nav.panes = vec![
            pane("parent", "w", server),
            terminal("sibling", "w"),
            terminal("last", "w"),
        ];
        let tab = LocalTab {
            id: VIEWER.into(),
            workspace: "w".into(),
            subagent: Some(Subagent {
                server: server.map(str::to_owned),
                parent: "side".into(),
                tool_call_id: "call".into(),
                task_id: Some("task".into()),
                title: "Investigate".into(),
            }),
        };
        let mut state = ServerState::default();
        state.local_tabs.push(tab);
        LocalTab::project(&mut state.local_tabs, &mut nav);
        state
            .layouts
            .insert("w".into(), layout(&["parent", "sibling", VIEWER, "last"]));
        let connection = connection();
        let saved = Saved::capture(
            nav.pane(VIEWER).unwrap(),
            &state.local_tabs,
            connection,
            None,
        )
        .unwrap();
        Self {
            state,
            nav,
            connection,
            saved,
        }
    }

    fn refresh(&mut self) {
        LocalTab::project(&mut self.state.local_tabs, &mut self.nav);
        self.state
            .layouts
            .get_mut("w")
            .unwrap()
            .reconcile(self.nav.panes_for("w").map(|pane| pane.id.as_str()));
    }

    fn layout_mut(&mut self) -> &mut Layout {
        self.state.layouts.get_mut("w").unwrap()
    }

    fn close(&mut self) -> ClosedPane {
        let closed =
            ClosedPane::record(self.nav.pane(VIEWER).unwrap(), &self.state.layouts["w"]).unwrap();
        self.state.local_tabs.clear();
        self.refresh();
        closed
    }

    fn target(&self) -> Option<Target> {
        self.saved.resolve(
            &self.nav.workspaces[0],
            &self.state,
            &self.nav,
            (self.connection, "host", &self.nav),
        )
    }
}

#[test]
fn a_closed_viewer_returns_as_a_fresh_local_tab_after_the_surviving_split() {
    let mut viewer = Viewer::new(None);
    let layout = viewer.layout_mut();
    layout.group("sibling", "parent", Direction::Down);
    layout.group(VIEWER, "parent", Direction::Left);
    assert!(layout.float("parent"));
    let closed = viewer.close();
    let split = viewer.state.layouts["w"].tabs[0].clone();

    let Some(Target::Subagent(agent)) = viewer.target() else {
        panic!("expected a device-local viewer");
    };
    let id = closed.add_subagent(&mut viewer.state, "w", agent).unwrap();
    viewer.refresh();
    assert_ne!(id, VIEWER);
    assert!(LocalTab::is_subagent(viewer.nav.pane(&id).unwrap()));
    let layout = &viewer.state.layouts["w"];
    assert_eq!(
        layout.tabs,
        [split, Tree::Leaf(id.clone()), Tree::Leaf("last".into())]
    );
    assert_eq!(layout.focus, id);
    assert!(layout.is_floating("parent"));
    let agent = viewer.state.local_tabs[0].subagent.as_ref().unwrap();
    assert_eq!(agent.parent, "side");
    assert_eq!(agent.tool_call_id, "call");
    assert_eq!(agent.task_id.as_deref(), Some("task"));
    assert_eq!(agent.title, "Investigate");
}

#[test]
fn existing_calls_and_followups_are_selected_in_layout_order_only_while_mounted() {
    let mut viewer = Viewer::new(Some("host"));
    let mut followup = viewer.state.local_tabs[0].clone();
    followup.id = FOLLOWUP.into();
    followup.subagent.as_mut().unwrap().tool_call_id = "followup".into();
    viewer.state.local_tabs[0]
        .subagent
        .as_mut()
        .unwrap()
        .task_id = None;
    viewer.state.local_tabs.push(followup);
    viewer.refresh();
    viewer
        .layout_mut()
        .group(FOLLOWUP, "parent", Direction::Right);
    assert_eq!(viewer.target(), Some(Target::Select(FOLLOWUP.into())));

    viewer.nav.sessions[0].is_archived = true;
    assert_eq!(viewer.target(), None);
    viewer.nav.sessions[0].is_archived = false;
    viewer.layout_mut().reconcile(["parent", VIEWER]);
    assert_eq!(viewer.target(), Some(Target::Select(VIEWER.into())));
    viewer.layout_mut().reconcile(["parent"]);
    assert_eq!(viewer.target(), None);
}

#[test]
fn the_original_peer_must_still_own_a_live_session_even_with_a_matching_host_session() {
    let mut viewer = Viewer::new(Some("peer"));
    viewer.close();
    let mut peer = Navigation::default();
    let target = |connection, server, owner: &Navigation| {
        viewer.saved.resolve(
            &viewer.nav.workspaces[0],
            &viewer.state,
            &viewer.nav,
            (connection, server, owner),
        )
    };
    let original = viewer.connection;
    assert_eq!(target(original, "peer", &peer), None);
    peer.sessions.push(session("peer", None));
    assert!(
        matches!(target(original, "peer", &peer), Some(Target::Subagent(agent)) if agent.server.as_deref() == Some("peer"))
    );
    assert_eq!(target(connection(), "peer", &peer), None);
    assert_eq!(target(original, "host", &viewer.nav), None);
    peer.sessions[0].is_archived = true;
    assert_eq!(target(original, "peer", &peer), None);
    peer.sessions[0] = session("other", None);
    assert_eq!(target(original, "peer", &peer), None);
    peer.sessions[0] = session("peer", Some("home"));
    assert_eq!(target(original, "peer", &peer), None);
    let mut home = workspace("home");
    home.server_id = "peer".into();
    home.is_archived = true;
    peer.workspaces.push(home);
    assert_eq!(target(original, "peer", &peer), None);
}

#[test]
fn stale_parent_panes_cannot_reopen_or_redirect_the_viewer() {
    let mut viewer = Viewer::new(None);
    viewer.close();
    assert!(matches!(viewer.target(), Some(Target::Subagent(_))));
    viewer.nav.sessions[0].workspace_id = Some("other".into());
    assert_eq!(viewer.target(), None);
    viewer.nav.sessions[0].workspace_id = Some("w".into());
    for stale in [
        pane("elsewhere", "w", None),
        pane("parent", "other", None),
        pane("parent", "w", Some("peer")),
        terminal("parent", "w"),
    ] {
        viewer.nav.panes[0] = stale;
        assert_eq!(viewer.target(), None);
    }
    viewer.nav.panes[0] = pane("parent", "w", None);
    viewer.nav.panes[0].resource_id = Some("another-session".into());
    assert_eq!(viewer.target(), None);
    viewer.nav.panes.clear();
    assert_eq!(viewer.target(), None);
}

#[test]
fn blank_tabs_and_stale_local_descriptors_are_ineligible_for_history() {
    let mut viewer = Viewer::new(None);
    let pane = viewer.nav.pane(VIEWER).unwrap();
    let capture = |tabs: &[LocalTab]| Saved::capture(pane, tabs, viewer.connection, None);
    assert!(capture(&[]).is_none());
    let tabs = &mut viewer.state.local_tabs;
    tabs[0].workspace = "other".into();
    assert!(capture(tabs).is_none());
    tabs[0].workspace = "w".into();
    tabs[0].subagent.as_mut().unwrap().server = Some("peer".into());
    assert!(capture(tabs).is_none());
    tabs[0].subagent.as_mut().unwrap().server = None;
    tabs[0].subagent.as_mut().unwrap().tool_call_id = "different".into();
    assert!(capture(tabs).is_none());
    tabs[0].subagent = None;
    viewer.refresh();
    let blank = viewer.nav.pane(VIEWER).unwrap();
    assert!(ClosedPane::record(blank, &viewer.state.layouts["w"]).is_none());
}
