use super::*;
use serde_json::{Value, json};

fn project() -> Value {
    json!({
        "id": "app", "name": "App", "createdAt": "2026-01-01", "origin": "codevisor",
        "repoKey": "github.com/team/app", "repoUrl": "git@GitHub.com:Team/App.git",
        "locations": [
            {"id":"elsewhere","serverId":"host","folderPath":"/other","projectId":"app"},
            {"id":"here","serverId":"composer","folderPath":"/src/app","projectId":"APP","isGitRepository":true}
        ]
    })
}

fn select(rows: Value) -> Result<ActiveCheckout> {
    ActiveCheckout::select(serde_json::from_value(rows).unwrap(), "composer", "APP")
}

#[test]
fn sign_in_uses_only_the_actual_remote_and_exposes_only_its_host() {
    let mut row = project();
    for url in [
        "git@GitHub.com:Team/App.git",
        "github.com:team/app",
        "ssh://git@github.com:22/team/app.git",
        "https://user:secret@github.com/Team/App.git?token=secret#private",
    ] {
        row["repoUrl"] = json!(url);
        let selected = select(json!([row])).unwrap();
        assert_eq!(selected.git_host().unwrap().as_deref(), Some("github.com"));
    }
    for remote in [Value::Null, json!("file:///src/app"), json!("/tmp/app")] {
        row["repoUrl"] = remote;
        assert!(select(json!([row])).unwrap().git_host().unwrap().is_none());
    }

    row["repoUrl"] = json!("https://user:secret@github.com/team/replacement");
    let error = select(json!([row])).unwrap().git_host().unwrap_err();
    assert!(!format!("{error:#}").contains("secret"));
}

#[test]
fn missing_managed_ambiguous_or_foreign_checkouts_cannot_authorize_the_host() {
    let mut duplicate = project();
    duplicate["id"] = json!("APP");
    assert!(select(json!([])).is_err());
    assert!(select(json!([project(), duplicate])).is_err());
    let mut multiple = project();
    multiple["locations"][0]["serverId"] = json!("composer");
    assert!(select(json!([multiple])).is_err());
    for (field, value) in [
        ("/id", json!("other")),
        ("/locations/1/serverId", json!("other")),
        ("/locations/1/folderPath", json!("relative")),
        ("/locations/1/projectId", json!("other")),
        ("/locations/1/id", json!("")),
        ("/locations/1/isGitRepository", json!(false)),
    ] {
        let mut row = project();
        *row.pointer_mut(field).unwrap() = value;
        assert!(
            select(json!([row])).and_then(|p| p.git_host()).is_err(),
            "{field}"
        );
    }
    for field in ["isScratch", "isBot"] {
        let mut row = project();
        row[field] = json!(true);
        assert!(select(json!([row])).is_err());
    }
}

#[test]
fn an_imported_checkout_needs_a_matching_session_on_the_composer() {
    let mut row = project();
    row["origin"] = json!("imported");
    let checkout = select(json!([row])).unwrap();
    let mut sessions: Vec<Session> = serde_json::from_value(json!([
        {"projectId":"app","serverId":"host"},
        {"projectId":"other","serverId":"composer"},
        {"projectId":"app"}
    ]))
    .unwrap();
    assert!(!checkout.has_session(&sessions, "composer"));
    sessions.push(Session {
        server_id: Some("composer".into()),
        project_id: "APP".into(),
    });
    assert!(checkout.has_session(&sessions, "composer"));
}

#[test]
fn review_is_bound_to_the_exact_repository_and_local_location() {
    let original = select(json!([project()])).unwrap();
    let mut row = project();
    row["locations"][0]["folderPath"] = json!("/other-machine");
    assert!(select(json!([row])).unwrap() == original);
    for (field, value) in [
        ("/repoUrl", "https://github.com/team/app.git"),
        ("/repoKey", "github.com/team/other"),
        ("/createdAt", "2026-02-01"),
        ("/locations/1/id", "replacement"),
        ("/locations/1/folderPath", "/src/new"),
    ] {
        let mut row = project();
        *row.pointer_mut(field).unwrap() = json!(value);
        assert!(select(json!([row])).unwrap() != original, "{field}");
    }
}
