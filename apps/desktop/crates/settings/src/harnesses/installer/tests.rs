use super::*;

fn catalog() -> Harness {
    serde_json::from_value(json!({
        "id":"gemini","name":"Gemini CLI","symbolName":"sparkles","enabled":false,
        "readiness":{"state":"unavailable"},
        "installMethods":[
            {"id":"npm","label":"npm","command":"npm install -g @google/gemini-cli","available":true,"recommended":false},
            {"id":"brew","label":"Homebrew","command":"brew install gemini-cli","available":true,"recommended":true},
            {"id":"uv","label":"uv","command":"uv tool install demo","available":false,"recommended":false}
        ]
    })).unwrap()
}

#[test]
fn available_selection_precedes_memory_recommendation_and_first_method() {
    let mut h = catalog();
    let selected = |h: &Harness, current, saved| {
        Harness::selection(&h.methods(), current, saved).map(|m| m.id.to_owned())
    };
    for (choice, memory, expected) in [
        (None, None, "brew"),
        (Some("npm"), Some("brew"), "npm"),
        (None, Some("npm"), "npm"),
        (None, Some("uv"), "brew"),
        (Some("uv"), Some("npm"), "npm"),
        (Some("missing"), Some("missing"), "brew"),
    ] {
        assert_eq!(selected(&h, choice, memory).as_deref(), Some(expected));
    }
    h.install_methods[1].available = false;
    assert_eq!(
        Harness::selection(&h.methods(), None, None).unwrap().id,
        "npm"
    );
    h.install_methods[0].available = false;
    assert!(Harness::selection(&h.methods(), None, None).is_none());
}

#[test]
fn a_changed_or_ambiguous_command_cannot_use_a_previous_review() {
    let h = catalog();
    let approval = Review::new(&h, &h.install_methods[0]);
    for field in [
        "name",
        "command",
        "method",
        "duplicate",
        "harness",
        "label",
        "availability",
        "ready",
        "busy",
    ] {
        let mut current = catalog();
        match field {
            "name" => current.name = "Other CLI".into(),
            "command" => current.install_methods[0].command.push_str(" --force"),
            "method" => current.install_methods[0].id = "other".into(),
            "duplicate" => current
                .install_methods
                .push(current.install_methods[0].clone()),
            "label" => current.install_methods[0].label = "Different".into(),
            "availability" => current.install_methods[0].available = false,
            "harness" => current.id = "another-harness".into(),
            "ready" => current.readiness.state = "ready".into(),
            "busy" => {
                current.lifecycle =
                    Some(serde_json::from_value(json!({"phase":"updating"})).unwrap())
            }
            _ => unreachable!(),
        }
        assert!(approval.request(&current).is_none(), "{field}");
    }
}

#[test]
fn confirmation_uses_the_reviewed_method_even_after_catalog_reordering() {
    let mut h = catalog();
    let approval = Review::new(&h, &h.install_methods[0]);
    h.install_methods.reverse();
    let Some(Call::Post(path, body)) = approval.request(&h) else {
        panic!()
    };
    assert_eq!(path, "/v1/harnesses/gemini/install");
    assert_eq!(body, json!({"methodId":"npm"}));
}

#[test]
fn invisible_or_malformed_commands_are_never_offered() {
    for command in ["", "  ", "brew install demo\nnext", "a\u{202e}b", "demo\0"] {
        let mut h = catalog();
        h.install_methods[0].command = command.into();
        assert_eq!(
            Harness::selection(&h.methods(), Some("npm"), None)
                .unwrap()
                .id,
            "brew"
        );
    }
}

#[test]
fn installer_progress_names_the_actual_method_when_supplied() {
    let mut h = catalog();
    h.lifecycle =
        Some(serde_json::from_value(json!({"phase":"installing","methodId":"brew"})).unwrap());
    assert_eq!(h.status(), "Installing via Homebrew…");
    h.lifecycle = Some(serde_json::from_value(json!({"phase":"installing"})).unwrap());
    assert_eq!(h.status(), "Installing…");
}

#[test]
fn a_new_connection_or_a_lost_route_invalidates_the_reviewed_machine() {
    let local = || {
        let client = Client::new("http://127.0.0.1:4000", None).unwrap();
        let machine = serde_json::from_value(
            json!({"id":"mac","machineId":"first","name":"Work","platform":"darwin","version":"1"}),
        )
        .unwrap();
        client.bind_local(&machine).unwrap();
        client
    };
    let client = local();
    let mut routes = HarnessRoutes::default();
    routes.replace(vec![("mac".into(), client.clone())]);
    let mut target = Target {
        id: "mac".into(),
        name: "Work".into(),
        connection: client.connection_id(),
        host: routes.current(&client),
    };
    assert!(target.matches(&client));
    assert!(!target.matches(&local()));
    target.id = "other".into();
    assert!(!target.matches(&client));
    target.id = "mac".into();
    routes.replace(vec![]);
    assert!(!target.matches(&client));
}

#[test]
fn older_profiles_have_no_preference_and_only_stable_method_ids_round_trip() {
    let mut settings: SettingsPreferences = serde_json::from_value(json!({})).unwrap();
    assert!(settings.harness_install_methods.is_empty());
    assert!(
        serde_json::to_value(&settings)
            .unwrap()
            .get("harnessInstallMethods")
            .is_none()
    );
    let h = catalog();
    let review = Review::new(&h, &h.install_methods[0]);
    for receipt in [None, Some(Receipt { accepted: false })] {
        assert!(review.clone().remember(receipt, &mut settings).is_err());
        assert!(settings.harness_install_methods.is_empty());
    }
    review
        .remember(Some(Receipt { accepted: true }), &mut settings)
        .unwrap();
    let saved = serde_json::to_value(&settings).unwrap();
    assert_eq!(saved["harnessInstallMethods"], json!({"gemini":"npm"}));
    assert_eq!(
        serde_json::from_value::<SettingsPreferences>(saved).unwrap(),
        settings
    );
}
