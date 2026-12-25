use super::*;
use serde_json::json;

fn app(machine: Option<&str>) -> Resource {
    Resource {
        view_id: "view-1".into(),
        machine_id: machine.map(str::to_owned),
        server_id: "plugin".into(),
        server_name: "Test Events".into(),
        tool_name: "show_events".into(),
        resource_uri: "ui://test-events/events.html".into(),
    }
}

fn pane(tab: Tab) -> Pane {
    let mut record = tab.body();
    let fields = record.as_object_mut().unwrap();
    fields.insert("id".into(), json!("tab"));
    fields.insert("workspaceId".into(), json!("root"));
    fields.insert("revision".into(), json!(1));
    fields.insert("createdAt".into(), json!("2026-12-01T00:00:00Z"));
    serde_json::from_value(record).unwrap()
}

fn chat(session: &str) -> Pane {
    let mut chat = pane(Tab::new("chat", "Chat"));
    chat.resource_kind = Some("session".into());
    chat.resource_id = Some(session.into());
    chat
}

#[test]
fn swift_app_records_are_round_tripped_without_publishing_the_local_chat_owner() {
    let record = pane(Tab::app(&app(Some("peer"))));
    assert_eq!(record.provider_id, "plugin-app");
    assert_eq!(record.pane_type, "app");
    assert_eq!(record.resource_kind.as_deref(), Some("app-view"));
    assert_eq!(record.resource_id.as_deref(), Some("view-1"));
    assert_eq!(record.title, "Test Events");
    assert!(resource_for(&record, "host") == Some(app(Some("peer"))));
    let metadata =
        serde_json::from_str::<serde_json::Value>(record.metadata.as_deref().unwrap()).unwrap();
    assert_eq!(
        metadata,
        json!({
            "viewId":"view-1", "serverId":"plugin","machineId":"peer","serverName":"Test Events",
            "toolName":"show_events","resourceUri":"ui://test-events/events.html"
        })
    );
}

#[test]
fn an_unscoped_app_uses_the_workspace_machine_but_a_mismatched_tab_is_rejected() {
    let mut tab = pane(Tab::app(&app(None)));
    assert!(resource_for(&tab, "host") == Some(app(Some("host"))));
    tab.resource_id = Some("second".into());
    assert!(resource_for(&tab, "host").is_none());
}

#[test]
fn a_remote_plugin_never_uses_the_originating_chat_connection_as_a_fallback() {
    let host = Client::new("http://127.0.0.1:9101", None).unwrap();
    let peer = Client::remote("http://127.0.0.1:9102", "sample".into()).unwrap();
    let mut routes = Routes::default();
    let owner = app(Some("peer"));
    assert!(client_for(&host, "host", &routes, &owner).is_none());
    routes.peers.push(("peer".into(), peer.clone()));
    assert!(client_for(&host, "host", &routes, &owner).is_none());
    routes.peers.push(("host".into(), host.clone()));
    let selected = client_for(&host, "host", &routes, &owner).unwrap();
    assert!(selected.connection_id() == peer.connection_id());
    assert!(client_for(&host, "host", &routes, &app(None)).is_none());
    assert!(
        client_for(&host, "host", &routes, &app(Some("host")))
            .unwrap()
            .connection_id()
            == host.connection_id()
    );
    routes.peers.clear();
    assert!(client_for(&host, "host", &routes, &owner).is_none());
}

#[test]
fn cold_restoration_does_not_guess_the_owner_from_the_first_or_selected_chat() {
    let first = chat("first");
    let second = chat("second");
    let other = pane(Tab::new("file", "Notes"));
    let panes = [&other, &first, &second];
    assert!(owner_chat(panes.into_iter(), None).is_none());
    assert!(owner_chat(panes.into_iter(), Some("missing")).is_none());
    assert_eq!(owner_chat(panes.into_iter(), Some("second")), Some(&second));
    assert_eq!(owner_chat([&first, &other].into_iter(), None), Some(&first));
    assert!(owner_chat([&first, &first].into_iter(), Some("first")).is_none());
}

#[test]
fn horizontal_ancestors_reserve_the_minimum_width_for_a_side_by_side_app() {
    use crate::layout::{Tree, floating::Size};
    let tree = Tree::Split {
        direction: Direction::Right,
        ratio: 0.25,
        first: Box::new(Tree::Leaf("left".into())),
        second: Box::new(Tree::Split {
            direction: Direction::Down,
            ratio: 0.4,
            first: Box::new(Tree::Leaf("upper".into())),
            second: Box::new(Tree::Leaf("lower".into())),
        }),
    };
    let width = |id| {
        tree.leaf_size(
            id,
            Size {
                width: 1001.,
                height: 800.,
            },
        )
        .map(|size| size.width)
    };
    assert_eq!(width("left"), Some(320.));
    assert_eq!(width("upper"), Some(680.));
    assert_eq!(width("lower"), Some(680.));
    assert_eq!(width("other"), None);
}

#[test]
fn expansion_tracks_the_owning_chat_after_splitting_floating_and_detaching() {
    use crate::layout::Layout;
    use desktop_transcript::PluginPlacement::*;
    let mut layout = Layout::default();
    layout.reconcile(["chat", "app", "other"]);
    let position = |layout: &Layout| placement::position(Some(layout), "chat", "app");
    assert_eq!(position(&layout), Tab);
    layout.group("app", "chat", Direction::Right);
    assert_eq!(position(&layout), Split);
    assert_eq!(placement::position(Some(&layout), "other", "app"), Tab);
    assert!(layout.float("app"));
    assert_eq!(position(&layout), Floating);
    assert!(layout.dock("app"));
    assert_eq!(position(&layout), Split);
    layout.detach("app");
    assert_eq!(position(&layout), Tab);
}

#[test]
fn revealing_never_creates_a_pane_or_picks_an_ambiguous_or_replaced_target() {
    use desktop_transcript::PluginPlacement;
    use placement::Destination::*;
    let connection = || {
        Client::new("http://127.0.0.1:8976", None)
            .unwrap()
            .connection_id()
    };
    let original = connection();
    let resource = app(Some("host"));
    let tab = pane(Tab::app(&resource));
    let expand = PluginAppRequest::Expand(resource.clone());
    let reveal = PluginAppRequest::Reveal(PluginTab {
        resource,
        placement: PluginPlacement::Tab,
        pane: tab.id.clone(),
        connection: original,
    });
    let route = |panes: &[Pane], request: &PluginAppRequest, current| {
        placement::destination(panes.iter(), "host", request, current)
    };
    assert_eq!(route(&[], &expand, original), Some(Expand));
    assert_eq!(route(&[], &reveal, original), None);
    assert_eq!(
        route(std::slice::from_ref(&tab), &reveal, original),
        Some(Existing(tab.id.clone()))
    );
    assert_eq!(
        route(std::slice::from_ref(&tab), &reveal, connection()),
        None
    );
    let mut duplicate = tab.clone();
    duplicate.id = "new".into();
    assert_eq!(
        route(std::slice::from_ref(&duplicate), &reveal, original),
        None
    );
    assert_eq!(route(&[tab, duplicate], &expand, original), None);
    let remote = pane(Tab::app(&app(Some("remote"))));
    assert_eq!(route(&[remote], &reveal, original), None);
}

#[test]
fn plugin_artwork_follows_the_local_provider_or_the_exact_app_owner() {
    let host = Client::new("http://127.0.0.1:9101", None).unwrap();
    let peer = Client::remote("http://127.0.0.1:9102", "demo".into()).unwrap();
    let mut routes = Routes::default();
    let local = pane(Tab::plugin("events", "history", "Events"));
    let (owner, id) = plugin_owner(&local, &host, "host", &routes).unwrap();
    assert_eq!(owner.connection_id(), host.connection_id());
    assert_eq!(id, "events");
    let mut remote = pane(Tab::app(&app(Some("peer"))));
    assert!(plugin_owner(&remote, &host, "host", &routes).is_none());
    routes
        .peers
        .extend([("host".into(), host.clone()), ("peer".into(), peer.clone())]);
    let (owner, id) = plugin_owner(&remote, &host, "host", &routes).unwrap();
    assert_eq!(owner.connection_id(), peer.connection_id());
    assert_eq!(id, "plugin");
    remote.resource_id = Some("another".into());
    assert!(plugin_owner(&remote, &host, "host", &routes).is_none());
    assert!(
        plugin_owner(
            &pane(Tab::plugin("valid", "..", "Invalid")),
            &host,
            "host",
            &routes
        )
        .is_none()
    );
}
