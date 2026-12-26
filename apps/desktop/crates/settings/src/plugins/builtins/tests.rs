use super::*;

fn browser(id: &str) -> Server {
    let mut server = crate::plugins::tests::server();
    server.id = id.into();
    server.kind = "browserUse".into();
    server.name = "Browser Use".into();
    server.connection_state = "connected".into();
    server
}

#[test]
fn each_machine_uses_its_own_unique_builtin_not_a_managed_namesake() {
    let source = Plugin::new(&browser("source-id"), Tool::Browser).unwrap();
    let peer = browser("peer-id");
    let destination = source.on_peer(std::slice::from_ref(&peer)).unwrap();
    assert_eq!(destination.id, "peer-id");
    assert!(source.on_peer(&[]).is_err());
    assert!(
        source
            .on_peer(&[peer.clone(), browser("duplicate")])
            .is_err()
    );

    let mut managed = crate::plugins::tests::server();
    managed.id = peer.id.clone();
    assert!(source.on_peer(&[peer, managed.clone()]).is_err());
    managed.name = source.name.clone();
    assert!(source.on_peer(&[managed]).is_err());
    assert!(source.on_peer(&[browser("..")]).is_err());
}

#[test]
fn a_remote_session_distinguishes_namesakes_and_rejects_a_renamed_target() {
    let relay = Client::remote("http://127.0.0.1:4002", "fixture".into()).unwrap();
    let local = Client::new("http://127.0.0.1:4001", None).unwrap();
    let mut routes = crate::routes::MachineRoutes::default();
    routes.replace(vec![
        ("remote".into(), relay.clone()),
        ("local".into(), local),
    ]);
    let grants = routes.grants(&relay).unwrap();
    let roster = |name: &str| {
        serde_json::from_value::<Roster>(json!({"machines":[
            {"id":"remote", "name":"Studio", "online":true, "isCurrent":true},
            {"id":"local", "name":name, "online":true, "isCurrent":false}
        ]}))
        .unwrap()
    };
    let members = roster("Studio");
    let peer = members.machines().find(|m| !m.is_current).unwrap();
    let mut host = grants.destination(&members, peer).unwrap();
    host.name = machine_label(&members, peer);
    assert_eq!(host.name, "Studio · local");
    assert!(host.belongs_to(relay.connection_id()));
    assert!(!host.current());
    let target = Target {
        host,
        plugin: Plugin::new(&browser("browser"), Tool::Browser).unwrap(),
    };
    assert!(target.still_named(&members));
    assert!(!target.still_named(&roster("Office")));
}

#[test]
fn availability_requires_the_right_machine_tool_and_effective_state() {
    let plugin = Plugin::new(&browser("browser"), Tool::Browser).unwrap();
    let state = || MachineState {
        machine_id: "peer".into(),
        server: browser("browser"),
        enabled: false,
        disabled_here: true,
    };
    let suppressed = state().check("peer", &plugin).unwrap();
    assert_eq!(suppressed.switch, Switch::Suppressed);
    assert_eq!(suppressed.status, "Off");
    assert_eq!(suppressed.mark, Mark::Quiet);
    let mut enabled = state();
    enabled.disabled_here = false;
    enabled.enabled = true;
    let ready = enabled.check("peer", &plugin).unwrap();
    assert_eq!(ready.switch, Switch::On);
    assert_eq!(ready.mark, Mark::Ready);
    let mut disabled = state();
    disabled.disabled_here = false;
    disabled.server.enabled = false;
    assert_eq!(disabled.check("peer", &plugin).unwrap().switch, Switch::Off);
    assert!(state().check("other", &plugin).is_err());
    let mut wrong = state();
    wrong.server.kind = "managed".into();
    assert!(wrong.check("peer", &plugin).is_err());
    let mut changed = state();
    changed.server.id = "other".into();
    assert!(changed.check("peer", &plugin).is_err());
    let mut renamed = state();
    renamed.server.name = "Different plugin".into();
    assert!(renamed.check("peer", &plugin).is_err());
    let mut inconsistent = state();
    inconsistent.enabled = true;
    assert!(inconsistent.check("peer", &plugin).is_err());
}

#[test]
fn machine_status_tracks_fleet_readiness_even_when_chrome_needs_setup() {
    let plugin = Plugin::new(&browser("browser"), Tool::Browser).unwrap();
    for (connection, mark, label) in [
        ("disconnected", Mark::Ready, "Ready"),
        ("connecting", Mark::Connecting, "Connecting…"),
        ("unavailable", Mark::Attention, "Setup required"),
        ("needsSetup", Mark::Attention, "Setup required"),
        ("expired", Mark::Attention, "Authorization required"),
        ("error", Mark::Attention, "Needs attention"),
    ] {
        let mut server = browser("browser");
        server.connection_state = connection.into();
        let state = MachineState {
            machine_id: "peer".into(),
            server,
            enabled: true,
            disabled_here: false,
        };
        let availability = state.check("peer", &plugin).unwrap();
        assert_eq!(availability.switch, Switch::On);
        assert_eq!(availability.mark, mark);
        assert_eq!(availability.status, label);
    }
}

#[test]
fn managed_browser_availability_does_not_change_the_chrome_offer() {
    let mut config: Configuration =
        serde_json::from_value(json!({"chromeAvailable":true,"extensionSetupMode":"webStore"}))
            .unwrap();
    assert_eq!(Setup::browser(&config).managed_status(), None);
    config.managed_available = Some(true);
    assert_eq!(
        Setup::browser(&config).managed_status(),
        Some("Managed browser available")
    );
    assert_eq!(
        Setup::browser(&config).installer(),
        Some(Destination::WebStore)
    );
    config.managed_available = Some(false);
    assert_eq!(
        Setup::browser(&config).managed_status(),
        Some("Managed browser unavailable")
    );
    assert_eq!(
        Setup::browser(&config).installer(),
        Some(Destination::WebStore)
    );
    config.chrome_connected = true;
    assert_eq!(Setup::browser(&config).installer(), None);
    assert_eq!(
        Setup::browser(&config).managed_status(),
        Some("Managed browser unavailable")
    );
}

#[test]
fn direct_remote_plugin_details_never_offer_management_or_local_privacy_actions() {
    for (tool, platform, guide) in [
        (Tool::Computer, "darwin", true),
        (Tool::Browser, "darwin", false),
        (Tool::Computer, "linux", false),
        (Tool::Computer, "win32", false),
    ] {
        let machine = Machine::direct(tool, "  Studio  ", platform);
        assert_eq!(machine.name, "Studio");
        assert!(
            matches!(machine.state,State::Direct { mac_permissions } if mac_permissions == guide)
        );
    }
    for name in ["", "  ", "bad\nlabel"] {
        assert_eq!(
            Machine::direct(Tool::Computer, name, "darwin").name,
            "Connected machine"
        );
    }
}
