use super::*;

fn entry() -> Entry {
    serde_json::from_value(json!({
        "id":"sample.dev/plugin","publisher":"Example","name":"Plugin","version":"1",
        "description":"Find messages","install":{"kind":"remote","url":"https://example.test/secret?hidden=1"}
    })).unwrap()
}

#[test]
fn catalog_receipt_matches_the_cloud_contract_without_setup_values_or_tool_details() {
    let entry: Entry = serde_json::from_value(json!({
        "id":"io.github.Acme/notes", "publisher":"Acme", "name":"Notes", "version":"1.2.0",
        "description":"Find notes", "ageRating":13,
        "install":{"kind":"remote", "url":"https://example.test/private",
            "fields":[{"key":"header:auth","type":"secret","label":"Key","default":"sensitive"}]},
        "capabilities":{
            "tools":[{"name":"lookup","description":"List private notes"},{"name":"edit","effects":"external-write"}],
            "events":[{"name":"create"}],
            "panes":[{"title":"Notes","resourceUri":"ui://notes"}],
            "ingress":[{"name":"updates"}]
        }
    })).unwrap();
    let policy: Policy = serde_json::from_value(json!({
        "supportedAgeRating":16, "blocks":[],
        "ageRatings":[
            {"pluginId":"io.github.Acme/other", "minimumAge":4},
            {"pluginId":"io.github.Acme/notes", "minimumAge":18}
        ]
    }))
    .unwrap();
    let preview = Preview::new(entry, &policy);
    assert!(preview.summary().contains("18+"));
    let body = serde_json::to_value(preview.receipt()).unwrap();
    assert_eq!(
        body,
        json!({
            "pluginId":"io.github.Acme/notes",
            "consentKey":"aab152b146de6abba36b8f8bca0053106d3379271d63a101d2a5cc53ca79e407",
            "noticeVersion":1,
            "metadata":{
                "name":"Notes","version":"1.2.0","publisher":"io.github.acme",
                "description":"Find notes","ageRating":18,
                "capabilities":{"tools":2,"events":1,"skills":0,"panes":1,"ingress":1}
            }
        })
    );
}

#[test]
fn policy_absence_and_unknown_ratings_keep_the_declared_age() {
    for ratings in [
        json!([]),
        json!([{"pluginId":"sample.dev/other","minimumAge":16}]),
        json!([{"pluginId":"sample.dev/plugin","minimumAge":17}]),
    ] {
        let policy: Policy = serde_json::from_value(json!({"ageRatings":ratings})).unwrap();
        let mut entry = entry();
        entry.age_rating = Some(9);
        let preview = Preview::new(entry, &policy);
        assert!(preview.summary().contains("9+"));
        let body = serde_json::to_value(preview.receipt()).unwrap();
        assert_eq!(body["metadata"]["ageRating"], 9);
    }
}

#[test]
fn optional_authorization_requires_the_selected_mode_and_respects_skip() {
    let entry = entry();
    for (mode, on, expected, skip) in [
        (OAuth::None, false, None, false),
        (OAuth::Optional, false, Some("none"), true),
        (OAuth::Optional, true, Some("oauth"), false),
        (OAuth::Required, false, Some("oauth"), false),
    ] {
        let values = Values([("oauth".into(), on.to_string())].into());
        let (Call::Post(path, body), setup) = entry.install_request(mode, &values).unwrap() else {
            panic!()
        };
        assert_eq!(path, "/v1/plugins/catalog/sample.dev%2Fplugin/install");
        assert_eq!(body["authType"].as_str(), expected);
        assert_eq!(matches!(setup, Setup::SkipSignIn), skip);
    }
}

#[test]
fn package_preview_shows_the_executable_without_local_paths_or_arguments() {
    let mut entry = entry();
    entry.install = serde_json::from_value(json!({
        "kind":"package",
        "command":"/private/bin/runner",
        "args":["sensitive"]
    }))
    .unwrap();
    let preview = Preview::new(entry, &Policy::default()).summary();
    assert!(preview.contains("“runner” with 1 argument on the connected machine"));
    assert!(!preview.contains("private") && !preview.contains("sensitive"));
    assert!(preview.contains("hasn’t listed its capabilities"));
}

#[test]
fn moderation_uses_the_registry_owner_and_never_a_publisher_display_label() {
    let mut entry = entry();
    entry.publisher = "Visually Similar".into();
    entry.id = "io.github.ACME/tool_2".into();
    assert_eq!(entry.owner().unwrap().id(), "io.github.acme");
    for id in [
        "custom:example.com",
        "bad",
        "/one",
        "org/",
        "../one",
        "a/b/extra",
        "a/b%2fx",
        "a/.?x",
    ] {
        entry.id = id.into();
        assert!(entry.owner().is_none(), "{id}");
    }
}

#[test]
fn catalog_matches_each_word_and_filters_blocked_publishers_by_id() {
    let entry = entry();
    assert!(entry.matches("messages sample.dev example"));
    assert!(!entry.matches("sample.dev missing"));
    assert!(entry.listed());
    let store = publishers::Store::default();
    store.confirm(&entry.owner().unwrap(), true);
    assert!(entry.hidden_by(&store.snapshot()));
    let summary = Preview::new(entry, &Policy::default()).summary();
    assert!(!summary.contains("hidden"));
    assert!(!summary.contains("secret"));
}
