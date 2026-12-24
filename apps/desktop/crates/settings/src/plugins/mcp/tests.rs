use super::*;
use review::Review;

fn values(items: &[(&str, &str)]) -> Values {
    Values(
        items
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect(),
    )
}

#[test]
fn unchanged_secrets_are_omitted_and_removal_is_explicit() {
    let mut body = json!({});
    let input = values(&[
        ("replace-0", ""),
        ("replace-1", "new"),
        ("remove-2", "true"),
    ]);
    pairs(
        &mut body,
        &input,
        true,
        &["A".into(), "B".into(), "C".into()],
    )
    .unwrap();
    assert_eq!(body, json!({"headers":{"B":"new"},"removeHeaders":["C"]}));
}

#[test]
fn headers_are_case_insensitive_and_conflicting_secret_edits_are_rejected() {
    let input = values(&[("key-1", "TOKEN"), ("value-1", "new")]);
    assert!(pairs(&mut json!({}), &input, true, &["token".into()]).is_err());
    assert!(pairs(&mut json!({}), &input, false, &["token".into()]).is_ok());
    let input = values(&[("replace-0", "new"), ("remove-0", "true")]);
    assert!(pairs(&mut json!({}), &input, false, &["key".into()]).is_err());
}

#[test]
fn rejects_invalid_header_names_and_multiline_values_for_new_and_saved_headers() {
    for (name, value) in [("Bad\tHeader", "x"), ("X-Tool", "value\r\nExtra: secret")] {
        let input = values(&[("key-0", name), ("value-0", value)]);
        assert!(pairs(&mut json!({}), &input, true, &[]).is_err());
    }
    let replacement = values(&[("replace-0", "value\nextra")]);
    assert!(pairs(&mut json!({}), &replacement, true, &["Token".into()]).is_err());
}

#[test]
fn change_preview_identifies_destination_and_removed_names_without_credentials() {
    let body = json!({
        "name":"Test", "url":"https://MCP.example.test:8787/private?secret=hidden",
        "headers":{"Auth":"hidden"}, "removeHeaders":["X-Old"],
        "authType":"bearer", "bearerToken":"hidden"
    });
    let review = Review::new(None, &body).unwrap();
    assert!(
        review.detail.contains("https://mcp.example.test:8787") && review.detail.contains("X-Old")
    );
    assert!(!review.detail.contains("hidden") && !review.detail.contains("private"));
    assert!(review.detail.contains("bearer token") && review.detail.contains("1 HTTP header"));
    let Some(Grant::Custom(receipt)) = review.grant else {
        panic!()
    };
    assert_eq!(
        serde_json::to_value(receipt).unwrap(),
        json!({
            "pluginId": "custom:mcp.example.test",
            "consentKey": "dcae3d00a5bfb4b7d4c066d35f9bc6a11daf7dcb489f3069e88555180e4fde8b",
            "noticeVersion": 1,
            "metadata": {"name":"Test","publisher":"mcp.example.test","version":"custom"}
        })
    );
}

#[test]
fn leaving_bearer_auth_explicitly_clears_the_token_and_warns_before_saving() {
    let mut server = crate::plugins::tests::server();
    server.auth_type = "bearer".into();
    server.url = Some("https://example.test".into());
    for method in ["none", "oauth", "bearer"] {
        let input = values(&[
            ("name", "Test"),
            ("url", "https://example.test"),
            ("auth", method),
        ]);
        let body = payload(Some(&server), true, &input).unwrap();
        assert_eq!(body.get("bearerToken").is_some(), method != "bearer");
        let review = Review::new(Some(&server), &body).unwrap();
        assert!(review.grant.is_none());
        let Call::Patch(_, patch) = review.patch(&server, body.clone()) else {
            panic!()
        };
        assert!(patch.get("url").is_none());
        assert_eq!(patch["authType"], method);
        assert_eq!(
            review.detail.contains("removes the saved bearer token"),
            method != "bearer"
        );
        if method != "bearer" {
            assert_eq!(body["bearerToken"], "");
        } else {
            assert!(payload(None, true, &input).is_err());
        }
    }
}

#[test]
fn host_changes_require_fresh_consent_while_path_changes_still_warn_about_credentials() {
    let mut server = crate::plugins::tests::server();
    server.url = Some("https://MCP.example.test/v1".into());
    for (host, fresh) in [("mcp.example.test", false), ("api.example.test", true)] {
        let url = format!("https://{host}/v2?token=hidden");
        let input = values(&[("name", "Test"), ("url", &url), ("auth", "oauth")]);
        let body = payload(Some(&server), true, &input).unwrap();
        let review = Review::new(Some(&server), &body).unwrap();
        assert_eq!(review.grant.is_some(), fresh);
        assert!(review.detail.contains("saved headers"));
        assert!(review.detail.contains(host));
        assert!(!review.detail.contains("hidden"));
        assert!(Review::new(None, &body).unwrap().grant.is_some());
        let Call::Patch(_, patch) = review.patch(&server, body) else {
            panic!()
        };
        assert_eq!(patch["url"], url);
    }
}

#[test]
fn local_consent_compares_parsed_arguments_and_keeps_values_out_of_the_prompt() {
    let mut server = crate::plugins::tests::server();
    server.transport = "stdio".into();
    server.command = Some(r"C:\private\tool.exe".into());
    server.args = vec!["sensitive value".into()];
    for (line, fresh) in [
        (r#""C:\private\tool.exe" "sensitive value""#, false),
        (r"C:\private\tool.exe sensitive value", true),
        (r"C:\other\tool.exe 'sensitive value'", true),
    ] {
        let input = values(&[("name", "Test"), ("command", line)]);
        let body = payload(Some(&server), false, &input).unwrap();
        let review = Review::new(Some(&server), &body).unwrap();
        assert_eq!(review.grant.is_some(), fresh);
        assert_eq!(review.detail.contains("saved environment"), fresh);
        assert!(review.detail.contains("tool.exe"));
        assert!(!review.detail.contains("private") && !review.detail.contains("sensitive"));
        assert!(Review::new(None, &body).unwrap().grant.is_some());
        let Call::Patch(_, patch) = review.patch(&server, body) else {
            panic!()
        };
        assert_eq!(patch.get("command").is_some(), fresh);
        assert_eq!(patch.get("args").is_some(), fresh);
    }
}

#[test]
fn pending_edits_ignore_live_status_but_recheck_locations_and_authorization() {
    let mut expected = crate::plugins::tests::server();
    expected.url = Some("https://notes.example.test/mcp".into());
    let mut live = expected.clone();
    live.connection_state = "connected".into();
    live.tool_count = 4;
    assert!(review::current(&expected, &live));

    let mut changed = live.clone();
    changed.url = Some("https://notes.example.test/other".into());
    assert!(!review::current(&expected, &changed));
    let mut changed = live.clone();
    changed.header_names.push("New-Header".into());
    assert!(!review::current(&expected, &changed));
    live.auth_type = "bearer".into();
    assert!(!review::current(&expected, &live));

    expected.transport = "stdio".into();
    expected.url = None;
    expected.command = Some("runner".into());
    let mut changed = expected.clone();
    changed.args.push("other".into());
    assert!(!review::current(&expected, &changed));
}

#[test]
fn automatic_auth_and_stdio_have_disjoint_payloads() {
    let input = values(&[
        ("name", "Tool"),
        ("enabled", "true"),
        ("auth", "auto"),
        ("url", "https://example.com/mcp"),
        ("token", "unused"),
        ("command", "tool 'two words'"),
    ]);
    assert_eq!(
        payload(None, true, &input).unwrap(),
        json!({"name":"Tool","enabled":true,"transport":"http","url":"https://example.com/mcp"})
    );
    assert_eq!(
        payload(None, false, &input).unwrap(),
        json!({"name":"Tool","enabled":true,"transport":"stdio","command":"tool","args":["two words"],"authType":"none"})
    );
}
