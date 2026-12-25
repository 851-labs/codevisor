use super::*;

#[test]
fn readiness_explains_the_available_tools_and_setup_state() {
    for (count, label) in [
        (0, "Connected · 0 tools"),
        (1, "Connected · 1 tool"),
        (3, "Connected · 3 tools"),
    ] {
        assert_eq!(
            machine_status(Some(&json!({"state":"ready","toolCount":count}))),
            label
        );
    }
    assert_eq!(
        machine_status(Some(&json!({"state":"blocked","code":"unavailable"}))),
        "Setup required"
    );
    assert_eq!(machine_status(Some(&json!({"state":"idle"}))), "Ready");
}

#[test]
fn enabling_one_machine_keeps_the_others_off_and_checks_every_identity() {
    let mut machines = ["current", "chosen", "offline"].map(|id| Machine {
        id: id.into(),
        name: id.into(),
        online: id != "offline",
        is_current: id == "current",
    });
    let updates = only_on(&machines, "chosen", "Tool").unwrap();
    assert_eq!(
        updates,
        [
            ("enable|current|Tool".to_owned(), true),
            ("enable|chosen|Tool".to_owned(), false),
            ("enable|offline|Tool".to_owned(), true),
        ]
    );
    assert!(only_on(&machines, "offline", "Tool").is_none());
    assert!(only_on(&machines, "missing", "Tool").is_none());
    machines[2].id = "CHOSEN".into();
    assert!(only_on(&machines, "chosen", "Tool").is_none());
    machines[2].id = "cloud:unknown".into();
    assert!(only_on(&machines, "current", "Tool").is_none());
}

#[test]
fn a_machine_override_changes_one_key_and_re_enabling_writes_a_tombstone() {
    let machine = Machine {
        id: "remote".into(),
        name: "Test".into(),
        online: true,
        is_current: false,
    };
    let key = overlay_key(&machine, "Shell | Tools").unwrap();
    assert_eq!(key, "enable|remote|Shell | Tools");
    let overlays = serde_json::from_value(json!({"entries":[
        {"key":"other","value":null,"deleted":true,"timestamp":{"wallMs":82,"counter":4}}
    ]}))
    .unwrap();
    let off = json!({"entries": [change(&overlays, &key, true, 10, "device")]});
    assert_eq!(off["entries"].as_array().unwrap().len(), 1);
    assert_eq!(off["entries"][0]["timestamp"]["counter"], 5);
    let disabled_here: Synced = serde_json::from_value(off).unwrap();
    assert!(disabled(&disabled_here, &key));
    let on = json!({"entries": [change(&disabled_here, &key, false, 100, "device")]});
    assert_eq!(on["entries"][0]["deleted"], true);
    assert!(on["entries"][0]["value"].is_null());
    assert!(!disabled(&serde_json::from_value(on).unwrap(), &key));
}
