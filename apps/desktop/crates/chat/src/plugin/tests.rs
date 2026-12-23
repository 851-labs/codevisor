use super::{api::*, fields::*};
use desktop_transcript::question::PluginRequest;
use serde_json::{Value, json};

fn request(auth: &str) -> PluginRequest {
    serde_json::from_value(json!({
        "plugin":"mail", "catalogId":"mail/catalog", "serverId":"installed", "name":"Mail", "auth":auth
    })).unwrap()
}

fn server(id: &str, catalog: &str, auth: &str, state: &str) -> Server {
    serde_json::from_value(json!({
        "id":id,"catalogId":catalog,"authType":auth,"connectionState":state
    }))
    .unwrap()
}

#[test]
fn setup_follows_server_identity_and_catalog_identity_but_never_an_unrelated_plugin() {
    let request = request("none");
    assert!(server("installed", "new-id", "none", "connected").matches(&request));
    assert!(server("changed", "mail/catalog", "none", "connected").matches(&request));
    assert!(!server("changed", "different", "none", "connected").matches(&request));
    let mut unknown = request;
    unknown.catalog_id = None;
    unknown.server_id = None;
    let custom: Server = serde_json::from_value(
        json!({"id":"mail","authType":"none","connectionState":"connected"}),
    )
    .unwrap();
    assert!(!custom.matches(&unknown));
}

#[test]
fn installing_uses_typed_config_and_obeys_the_detected_auth_option() {
    let fields: Vec<Field> = serde_json::from_value(json!([
        {"key":"label","type":"string","label":"Label","required":true},
        {"key":"all","type":"boolean","label":"All"},
        {"key":"depth","type":"number","label":"Depth","min":0,"max":3},
        {"key":"token","type":"secret","label":"Token","generated":true},
        {"key":"private","type":"secret","label":"Private","when":{"key":"all","op":"eq","value":true}}
    ])).unwrap();
    let input = ["  Inbox  ", "false", "2", "discard", "hidden"];
    let values = values(&fields, |i| input[i].to_owned()).unwrap();
    for (mode, opt_in, expected) in [
        (SignIn::Required, false, Some("oauth")),
        (SignIn::Optional, false, Some("none")),
        (SignIn::Optional, true, Some("oauth")),
        (SignIn::None, true, None),
    ] {
        let operation = Operation::Install {
            id: "mail/catalog".into(),
            mode,
        };
        let call = operation.call(values.clone(), None, opt_in, false).unwrap();
        assert_eq!(call.route, "/v1/plugins/catalog/mail%2Fcatalog/install");
        let mut body = json!({"values":{"label":"Inbox","all":false,"depth":2.0}});
        if let Some(auth) = expected {
            body["authType"] = json!(auth);
        }
        assert_eq!(call.body, body);
    }
}

#[test]
fn invalid_or_hidden_account_values_do_not_get_submitted() {
    for (field, value) in [
        (json!({"type":"secret","required":true}), "  "),
        (json!({"type":"url"}), "javascript:alert(1)"),
        (json!({"type":"number","max":4}), "5"),
        (json!({"type":"number"}), "NaN"),
        (
            json!({"type":"choice","choices":[{"label":"All","value":"all"}]}),
            "unknown",
        ),
    ] {
        let mut field = field;
        field["key"] = json!("test");
        field["label"] = json!("Test");
        let field: Field = serde_json::from_value(field).unwrap();
        assert!(values(&[field], |_| value.into()).is_err());
    }
    let fields: Vec<Field> = serde_json::from_value(json!([
        {"type":"choice","label":"Kind","key":"kind","choices":[{"value":"direct","label":"Direct"}]},
        {"type":"secret","key":"token","label":"Token","required":true,"when":{"key":"kind","op":"neq","value":"direct"}}
    ])).unwrap();
    assert_eq!(
        values(&fields, |i| ["direct", ""][i].into()).unwrap(),
        json!({"kind":"direct"})
    );
}

#[test]
fn guided_account_keeps_the_generated_id_and_optional_name_separate_from_fields() {
    let operation = Operation::Account {
        id: "s /1".into(),
        guide_id: Some("guided".into()),
        oauth: false,
    };
    let call = operation
        .call(json!({"label":"value"}), Some("  Work "), false, true)
        .unwrap();
    assert_eq!(call.route, "/v1/plugins/s%20%2F1/accounts");
    assert_eq!(
        call.body,
        json!({"values":{"label":"value"},"id":"guided","label":"Work"})
    );
}

#[test]
fn account_and_server_authorization_take_distinct_routes_and_mark_remote_sign_in() {
    let account = Operation::Account {
        id: "s".into(),
        guide_id: None,
        oauth: true,
    };
    let call = account
        .call(json!({"team":"acme"}), None, false, true)
        .unwrap();
    assert_eq!(
        call.route,
        "/v1/plugins/s/accounts/oauth/start?crossDevice=1"
    );
    assert_eq!(call.body, json!({"values":{"team":"acme"}}));
    let server = Operation::Mcp { id: "s".into() };
    let call = server.call(Value::Null, None, false, false).unwrap();
    assert_eq!(call.route, "/v1/mcps/s/oauth-start");
    assert_eq!(call.body, json!({}));
    assert!(
        server
            .call(Value::Null, None, false, true)
            .unwrap()
            .route
            .ends_with("?crossDevice=1")
    );
}

#[test]
fn browser_sign_in_accepts_web_urls_only_and_checks_the_callback_scheme() {
    assert!(web_url("https://example.test/login?redirect=1"));
    for bad in [
        "file:///tmp/test",
        "javascript:bad",
        "foo:bar",
        "https://user:password@example.test/",
    ] {
        assert!(!web_url(bad));
    }
    let complete = Operation::Callback {
        scheme: "codevisor-test".into(),
    };
    assert!(
        complete
            .call(
                json!({"callbackUrl":"different://return"}),
                None,
                false,
                false
            )
            .is_err()
    );
    let body = json!({"callbackUrl":"codevisor-test://return?state=test&code=sample"});
    let call = complete.call(body.clone(), None, false, false).unwrap();
    assert_eq!(call.route, "/v1/plugins/oauth/complete");
    assert_eq!(call.body, body);
}
