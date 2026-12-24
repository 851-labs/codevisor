use super::*;
use methods::input;

#[test]
fn machine_defaults_offer_only_account_sign_in_and_list_unshadowed_keys_as_shared() {
    let mut providers: Vec<Provider> = serde_json::from_value(json!([
        {"id":"signed-in","name":"Signed In","methods":["api_key","oauth"],"credentialType":"oauth"},
        {"id":"mixed","name":"Mixed","methods":["api_key","oauth"],"credentialType":"api_key"},
        {"id":"key-only","name":"Key Only","methods":["api_key"]},
        {"id":"legacy","name":"Legacy","methods":[],"credentialType":"oauth"}
    ])).unwrap();
    let credentials = json!({
        "signed-in":{"type":"api_key","key":"underlying"},
        "mixed":{"type":"api_key","key":"fixture"},
        "xai":{"type":"api_key","key":"other"}
    });
    let doc = credentials::fixture(&[("pi-auth", &credentials.to_string())]);
    let inherited = Catalog::machine_default(&mut providers, None, Ok(doc)).unwrap();
    assert_eq!(inherited, ["Mixed", "xAI"]);
    let configured = providers
        .iter()
        .filter(|p| p.credential_type.is_some())
        .map(|p| p.id.as_str())
        .collect::<Vec<_>>();
    assert_eq!(configured, ["signed-in", "legacy"]);
    assert!(providers[0].available());
    assert!(!providers[3].available());
    assert!(!providers[2].available());
    assert!(providers[1].available() && providers[1].stored);
    assert!(matches!(providers[1].methods.as_slice(), [Method::Pi(kind)] if kind == "oauth"));
}

#[test]
fn a_missing_shared_snapshot_does_not_turn_opencode_keys_into_machine_actions() {
    let mut providers: Vec<Provider> = serde_json::from_value(json!([{
        "id":"example","name":"Example","credentialType":"api",
        "methods":[
            {"id":"0","label":"Key","type":"api","prompts":[]},
            {"id":"1","label":"Account","type":"oauth","prompts":[]}
        ]
    }]))
    .unwrap();
    let unavailable = Err(anyhow::anyhow!("offline"));
    assert!(Catalog::machine_default(&mut providers, Some("default"), unavailable).is_err());
    let provider = &providers[0];
    assert!(provider.credential_type.is_none());
    assert!(provider.available() && provider.stored);
    assert!(matches!(provider.methods.as_slice(), [Method::OpenCode { id, .. }] if id == "1"));
}

#[test]
fn pi_uses_its_own_route_and_first_select_option() {
    let method = Method::Pi("api_key".into());
    assert_eq!(Backend::Pi.providers(), "/v1/harnesses/pi/providers");
    assert_eq!(method.request(), json!({"method":"api_key"}));
    let prompt: Prompt = serde_json::from_value(json!({
        "id":"question","type":"select","message":"Where?",
        "options":[{"id":"one","label":"One","description":"First"},{"id":"two","label":"Two"}]
    }))
    .unwrap();
    assert_eq!(prompt.initial().unwrap(), "one");
    assert_eq!(prompt.options[0].hint.as_deref(), Some("First"));
}

#[test]
fn opencode_oauth_without_prompts_sends_only_the_method_id() {
    let method: Method = serde_json::from_value(json!({
        "type":"oauth", "id":"device", "label":"Use device code", "prompts":[]
    }))
    .unwrap();
    assert_eq!(method.request(), json!({"methodId":"device"}));
}

#[test]
fn opencode_only_sends_visible_answers_and_keeps_credentials_out_of_inputs() {
    let backend = Backend::OpenCode("profile/a".into());
    assert_eq!(
        backend.providers(),
        "/v1/harnesses/opencode/accounts/profile%2Fa/providers"
    );
    let method: Method = serde_json::from_value(json!({
        "type":"api", "id":"by-key", "label":"Use key",
        "prompts":[
            {"type":"select","key":"where","message":"Where?",
             "options":[{"value":"one","label":"One"},{"value":"two","label":"Two"}],"defaultValue":"two"},
            {"type":"text","key":"org","message":"Organization","options":[],
             "when":{"key":"where","op":"eq","value":"two"}},
            {"type":"text","key":"other","message":"Other","options":[],"required":false}
        ]
    })).unwrap();
    let Method::OpenCode { prompts, .. } = &method else {
        panic!()
    };
    assert_eq!(prompts[0].initial().unwrap(), "two");
    let mut data = Values(
        [
            (input("where"), "one".into()),
            (input("org"), " team ".into()),
            (input("other"), " ".into()),
            ("apiKey".into(), " fixture ".into()),
        ]
        .into(),
    );
    assert_eq!(
        method.body(&data).unwrap(),
        json!({
            "methodId":"by-key","inputs":{"where":"one"},"apiKey":"fixture"
        })
    );
    data.0.insert(input("where"), "two".into());
    assert_eq!(
        method.body(&data).unwrap()["inputs"],
        json!({"where":"two","org":"team"})
    );
    data.0.remove("apiKey");
    assert!(method.body(&data).is_err());
    data.0.insert("apiKey".into(), "first\nsecond".into());
    assert!(method.body(&data).is_err());
}

#[test]
fn rejects_duplicate_or_cross_harness_provider_descriptions() {
    let pi = json!({"id":"example","name":"Example","methods":["api_key","oauth"]});
    let joined = |items: Value| serde_json::from_value::<Vec<Provider>>(items).unwrap();
    let backend = Backend::OpenCode("profile".into());
    assert!(Catalog::validate(&Backend::Pi, &joined(json!([pi]))).is_ok());
    assert!(Catalog::validate(&backend, &joined(json!([pi]))).is_err());
    assert!(Catalog::validate(&Backend::Pi, &joined(json!([pi, pi]))).is_err());
    let mut unsafe_path = pi.clone();
    unsafe_path["id"] = json!("..");
    assert!(Catalog::validate(&Backend::Pi, &joined(json!([unsafe_path]))).is_err());
    let method = json!({"id":"0","label":"API Key","type":"api","prompts":[]});
    let open_code = json!({"id":"example","name":"Example","methods":[method]});
    assert!(Catalog::validate(&backend, &joined(json!([open_code]))).is_ok());
    assert!(Catalog::validate(&Backend::Pi, &joined(json!([open_code]))).is_err());
    let ambiguous = json!({
        "id":"example","name":"Example",
        "methods":[method,{"id":"0","label":"Sign In","type":"oauth","prompts":[]}]
    });
    assert!(Catalog::validate(&backend, &joined(json!([ambiguous]))).is_err());
    let duplicate = json!({"id":"example","name":"Example","methods":["oauth","oauth"]});
    assert!(Catalog::validate(&Backend::Pi, &joined(json!([duplicate]))).is_err());
}

#[test]
fn secret_prompts_never_prepopulate_and_oauth_ignores_an_unrelated_key_field() {
    for (kind, name, message) in [
        ("secret", "value", "Value"),
        ("text", "api-key", "Key"),
        ("text", "clientSecret", "Value"),
        ("text", "value", "Paste your API key"),
        ("text", "value", "Authorization code"),
        ("manual_code", "value", "Value"),
    ] {
        let prompt: Prompt = serde_json::from_value(json!({
            "type":kind,"key":name,"message":message,"options":[],"defaultValue":"untrusted"
        }))
        .unwrap();
        assert!(prompt.initial().is_none());
    }
    let oauth: Method = serde_json::from_value(json!({
        "id":"0","type":"oauth","label":"Connect","prompts":[]
    }))
    .unwrap();
    let values = Values([("apiKey".into(), "fixture".into())].into());
    assert_eq!(oauth.body(&values).unwrap(), json!({"methodId":"0"}));
}
