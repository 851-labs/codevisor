use super::*;

pub(super) fn server() -> Server {
    serde_json::from_value(json!({
        "id":"fixture","name":"Test","kind":"managed","canEdit":true,"canRemove":true,
        "transport":"http","enabled":true,"authType":"oauth","args":[],
        "connectionState":"needsAuthorization","toolCount":1
    }))
    .unwrap()
}

#[test]
fn only_http_oauth_connections_can_start_oauth_when_a_sign_in_is_needed() {
    let mut server = server();
    for (state, expected) in [
        ("needsAuthorization", true),
        ("expired", true),
        ("connected", false),
        ("disconnected", false),
        ("connecting", false),
        ("error", false),
    ] {
        server.connection_state = state.into();
        assert_eq!(server.awaits_authorization(), expected);
    }
    server.connection_state = "needsAuthorization".into();
    server.auth_type = "bearer".into();
    assert!(!server.awaits_authorization());
    server.auth_type = "oauth".into();
    server.transport = "stdio".into();
    assert!(!server.awaits_authorization());
}

#[test]
fn connection_summary_excludes_sensitive_url_parts_arguments_and_saved_values() {
    let mut server = server();
    server.url = Some("https://example.test/private?token=hidden".into());
    server.header_names = vec!["private".into()];
    let details = server.connection_info();
    assert!(details.contains(&("Server", "https://example.test".into())));
    assert!(details.contains(&("HTTP Headers", "1 configured".into())));
    assert!(
        details
            .iter()
            .all(|(_, value)| !value.contains("private") && !value.contains("hidden"))
    );
    server.transport = "stdio".into();
    server.command = Some("C:\\private\\program.exe".into());
    server.args = vec!["hidden".into()];
    server.environment_names = vec!["private".into()];
    let details = server.connection_info();
    assert!(details.contains(&("Command", "program.exe".into())));
    assert!(
        details
            .iter()
            .all(|(_, value)| !value.contains("private") && !value.contains("hidden"))
    );
}

#[test]
fn plugin_removal_warns_about_subscriptions_even_if_counts_are_unavailable() {
    assert!(removal_preview(None).contains("automations"));
    assert!(removal_preview(Some(2)).contains("2 automations"));
    assert!(removal_preview(Some(1)).contains("1 automation "));
    assert!(!removal_preview(Some(0)).contains("automations"));
}
