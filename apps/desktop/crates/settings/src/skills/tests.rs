use super::*;

#[test]
fn creation_uses_a_template_for_blank_content_and_preserves_pasted_front_matter() {
    let mut values = Values(
        [
            ("name".into(), " Deploy ".into()),
            ("description".into(), " Release guide ".into()),
            ("content".into(), "  \n".into()),
        ]
        .into(),
    );
    let Call::Post(route, body) = create_request(&values) else {
        panic!()
    };
    assert_eq!(route, "/v1/skills");
    assert_eq!(body, json!({"name":"Deploy","description":"Release guide"}));
    let pasted = "---\nname: other\ndescription: Checklist\n---\n\n  Step";
    values.0.insert("content".into(), format!("\n{pasted}\n"));
    let Call::Post(_, body) = create_request(&values) else {
        panic!()
    };
    assert_eq!(body["content"], pasted);
}

#[test]
fn edits_keep_raw_markdown_and_explain_validation_errors_without_quoting_the_file() {
    let document = "  ---\nname: deploy\n---\n\n  Step\n";
    let values = Values([("content".into(), document.into())].into());
    let call = update_request("/v1/skills/deploy", values.raw("content"));
    let Call::Put(route, body) = &call else {
        panic!()
    };
    assert_eq!(route, "/v1/skills/deploy");
    assert_eq!(body, &json!({"content":document}));
    let error = desktop_core::ServerError {
        status: reqwest::StatusCode::BAD_REQUEST,
        message: document.into(),
    }
    .into();
    let message = edit_error(&error);
    assert!(message.contains("description"));
    assert!(!message.contains("deploy"));
}

#[test]
fn a_removed_skill_keeps_the_draft_available_instead_of_suggesting_refresh() {
    let message = edit_error(
        &desktop_core::ServerError {
            status: reqwest::StatusCode::NOT_FOUND,
            message: "server response".into(),
        }
        .into(),
    );
    assert!(message.contains("Copy your edits"));
    assert!(!message.contains("server response"));
}

#[test]
fn accepts_supported_repositories_and_refs_but_rejects_embedded_credentials() {
    for source in [
        "github:org/repo/path#tag",
        "gitlab:org/repo",
        "git@example.test:org/repo.git",
        "ssh://git@example.test/repo",
        "https://example.test/org/repo.git#dev",
    ] {
        assert_eq!(skill_source(&format!("  {source}  ")).unwrap(), source);
    }
    for source in [
        "github:https://user@example.test/repo.git",
        "ssh://git:key@example.test/repo",
        "https://example.test/repo?access_token=fake",
        "owner/repo\nmore",
    ] {
        assert!(skill_source(source).is_err());
    }
}
#[test]
fn uses_the_directory_identity_for_read_update_and_removal() {
    let skill: Skill =
        serde_json::from_value(json!({"name":"Title","directoryName":"a b/#?"})).unwrap();
    assert_eq!(skill.path(), "/v1/skills/a%20b%2F%23%3F");
}
#[test]
fn discovery_keeps_installed_skills_visible_next_to_new_ones() {
    let found = serde_json::from_value(json!([
        {"name":"Existing","directoryName":"old","alreadyExists":true},
        {"name":"New","directoryName":"new","alreadyExists":false}
    ]))
    .unwrap();
    let form = candidates("owner/repo".into(), found).unwrap();
    assert_eq!(form.fields.len(), 2);
}
#[test]
fn already_installed_skills_cannot_be_reimported() {
    let skill: Skill = serde_json::from_value(
        json!({"name":"Title","directoryName":"title","alreadyExists":true}),
    )
    .unwrap();
    let form = candidates("owner/repo".into(), vec![skill]).unwrap();
    assert!(
        form.action(&Values([("title".into(), "true".into())].into()))
            .is_err()
    );
}

#[test]
fn import_sends_only_selected_directory_names_and_never_an_empty_selection() {
    let names = ["one".to_owned(), "two".to_owned()];
    let mut input = Values(
        [
            ("one".into(), "false".into()),
            ("installed".into(), "true".into()),
        ]
        .into(),
    );
    assert!(import("gitlab:owner/repo", &names, &input).is_err());
    input.0.insert("two".into(), "true".into());
    let Call::Post(route, body) = import("gitlab:owner/repo", &names, &input).unwrap() else {
        panic!()
    };
    assert_eq!(route, "/v1/skills/import-remote");
    assert_eq!(
        body,
        json!({"source":"gitlab:owner/repo","skillNames":["two"]})
    );
}
