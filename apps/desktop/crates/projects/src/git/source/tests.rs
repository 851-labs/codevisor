use super::*;
use crate::routes::Routes;
use desktop_core::Client;
use futures_util::FutureExt as _;
use serde_json::{Value, json};

fn snapshot(entries: Value) -> Result<Snapshot> {
    serde_json::from_value::<Snapshot>(json!({
        "projectId":"project","folderPath":"/home/person/code/site",
        "homeRelativePath":"code/site","envFiles":entries,"needsInitialCommit":false
    }))?
    .checked("project", "/home/person/code/site")
}

fn source() -> Snapshot {
    snapshot(json!([
        {"path":"server/.env.local","size":4},
        {"path":".envrc","size":2}
    ]))
    .unwrap()
}

fn review_for(source: Snapshot) -> Review {
    let client = |port| Client::new(&format!("http://127.0.0.1:{port}"), None).unwrap();
    Review::new(
        client(10001).connection_id(),
        client(10002).connection_id(),
        source,
    )
}

#[test]
fn recognizes_the_project_environment_names_and_rejects_aliases() {
    for name in [
        ".env",
        ".env.local",
        ".envrc",
        "apps/api/.dev.vars",
        ".dev.vars.staging",
    ] {
        assert!(snapshot(json!([{"path":name,"size":0}])).is_ok(), "{name}");
    }
    for name in [
        ".envrc.local",
        "config",
        ".env.",
        ".ENV",
        ".env.example.",
        "repo/../.env",
        "./.env",
        "app//.env",
        "folder\\..\\.env",
        "/etc/.env",
        "D:/dev/.env",
        ".git/hooks/.env",
        "nul/.env",
        "a\nb/.env",
        ".env.foo:bar",
        ".env.\u{202e}txt",
    ] {
        assert!(snapshot(json!([{"path":name,"size":0}])).is_err(), "{name}");
    }
    for name in ["api/.env", "API/.env"] {
        assert!(snapshot(json!([{"path":"api/.env","size":1},{"path":name,"size":2}])).is_err());
    }
    assert!(
        snapshot(json!([
            {"path":"résumé/.env","size":4},
            {"path":"re\u{301}sume\u{301}/.env","size":4}
        ]))
        .is_err()
    );
}

#[test]
fn binds_home_path_to_the_project_folder_and_rejects_redirects() {
    let current = source();
    assert!(!current.matches("another", "/home/person/code/site"));
    assert!(!current.matches("project", "/home/person/other/site"));
    for path in [
        "",
        "site/../other",
        "te",
        "other/site",
        "/code/site",
        "c:/code/site",
    ] {
        let mut current = source();
        current.home_relative_path = Some(path.into());
        assert!(
            current
                .checked("project", "/home/person/code/site")
                .is_err(),
            "{path}"
        );
    }
    let hidden = serde_json::from_value::<Snapshot>(json!({
        "projectId":"id","folderPath":"/home/alex/.config/site",
        "homeRelativePath":".config/site","envFiles":[]
    }))
    .unwrap()
    .checked("id", "/home/alex/.config/site")
    .unwrap();
    assert!(hidden.home_relative_path.is_none());
    let windows = serde_json::from_value::<Snapshot>(json!({
        "projectId":"id","folderPath":r"D:\Users\alex\code\site",
        "homeRelativePath":"code/site","envFiles":[]
    }))
    .unwrap()
    .checked("id", r"D:\Users\alex\code\site")
    .unwrap();
    assert_eq!(windows.home_relative_path.as_deref(), Some("code/site"));
}

#[test]
fn each_review_requires_a_fresh_opt_in_even_for_an_identical_list() {
    let mut first = review_for(source());
    let displayed = first.snapshot.clone();
    assert!(!first.approval());
    first.set_copy(&displayed, true);
    assert!(first.approval());
    let mut next = review_for(source());
    next.set_copy(&displayed, true);
    assert!(!next.approval());
    first.set_copy(&displayed, false);
    assert!(!first.approval());
    let mut empty = review_for(snapshot(json!([])).unwrap());
    empty.set_copy(&empty.snapshot.clone(), true);
    assert!(!empty.approval());
}

#[test]
fn ignores_reordered_file_list_but_never_adds_a_new_file_to_an_approval() {
    let offered = source();
    let reordered = snapshot(json!([
        {"path":".envrc","size":2},{"path":"server/.env.local","size":4}
    ]))
    .unwrap();
    assert!(offered == reordered);
    for (path, size) in [("server/.env.local", 2), (".dev.vars", 4)] {
        let new = snapshot(json!([
            {"path":".envrc","size":2},{"path":path,"size":size}
        ]))
        .unwrap();
        assert!(offered != new);
    }
}

#[test]
fn limits_counts_and_total_bytes_before_copy_is_enabled() {
    let listed = |count: usize, size: usize| {
        snapshot(Value::Array(
            (0..count)
                .map(|index| json!({"path":format!(".env.{index}"),"size":size}))
                .collect(),
        ))
    };
    assert!(listed(200, 1).is_ok());
    assert!(listed(201, 1).is_err());
    assert!(listed(1, 1024 * 1024 + 1).is_err());
    assert!(listed(8, 1024 * 1024).unwrap().fits());
    let mut large = review_for(listed(9, 1024 * 1024).unwrap());
    large.set_copy(&large.snapshot.clone(), true);
    assert!(!large.approval());
}

#[test]
fn files_are_checked_by_exact_path_and_utf8_length_without_echoing_contents() {
    let listed = source();
    let matched = json!({"path":"server/.env.local","contents":"A=2\n"});
    let rc = json!({"path":".envrc","contents":"é"});
    let mut valid: Vec<Content> = serde_json::from_value(json!([matched, rc])).unwrap();
    listed.check_contents(&mut valid).unwrap();
    let request = CloneRequest::new("id".into(), "https://git.example/team/site", "Site");
    let json = serde_json::to_value(Payload {
        request: &request,
        home_relative_path: listed.home_relative_path.as_deref(),
        env_files: valid,
    })
    .unwrap();
    assert_eq!(json["envFiles"], json!([rc, matched]));
    assert_eq!(json["homeRelativePath"], "code/site");
    assert_eq!(json["name"], "Site");
    for wrong in [
        json!([rc]),
        json!([rc, rc]),
        json!([rc, matched, matched]),
        json!([rc,{"path":"Server/.env.local","contents":"A=2\n"}]),
        json!([rc,{"path":"server/.env.local","contents":"example-value"}]),
        json!([rc,{"path":"server/.env.local","contents":"a\0bc"}]),
    ] {
        let mut data: Vec<Content> = serde_json::from_value(wrong).unwrap();
        assert_eq!(
            listed.check_contents(&mut data).unwrap_err().to_string(),
            CHANGED
        );
    }
}

#[test]
fn ordinary_clone_never_requests_source_data_or_sends_environment_fields() {
    let client = Client::new("http://127.0.0.1:10001", None).unwrap();
    let mut routes = Routes::new(client, Some("local".into()));
    let target = Destination::from(routes.current.clone());
    let request = CloneRequest::new("id".into(), "file:///repo", "Site");
    let post = post(&target, &request, None)
        .now_or_never()
        .unwrap()
        .unwrap()
        .build()
        .unwrap();
    assert_eq!(post.url().path(), "/v1/projects/from-git");
    let body: Value = serde_json::from_slice(post.body().unwrap().as_bytes().unwrap()).unwrap();
    assert_eq!(body, json!({"id":"id","name":"Site","url":"file:///repo"}));
    let review = review_for(source());
    assert!(review.check(&target, &request).is_err());
    routes.revoke();
    assert!(target.checked().is_err());
}

fn missing_checkout() -> (Routes, Destination) {
    use crate::{MissingCheckout, catalog::Catalog, git::Checkout};
    let dest = Client::new("http://127.0.0.1:10001", None).unwrap();
    let source = Client::remote("http://127.0.0.1:10002", "fixture".into()).unwrap();
    let mut routes = Routes::new(dest.clone(), Some("dest".into()));
    routes.replace(vec![
        ("dest".into(), "Desktop".into(), dest),
        ("source".into(), "Laptop".into(), source),
    ]);
    let mut catalog = Catalog::default();
    let mut peer = Catalog::default();
    peer.adopt(&serde_json::from_value(json!({
        "id":"project","name":"Site","createdAt":"2026-02-01","repoKey":"git.example/team/site",
        "repoUrl":"https://git.example/team/site.git",
        "locations":[{"serverId":"source","folderPath":"/home/person/code/site","isGitRepository":true}]
    })).unwrap());
    catalog.include_peer("source", peer);
    let missing = MissingCheckout {
        machine_id: "dest".into(),
        source: None,
        repo_key: "git.example/team/site".into(),
        name: "Site".into(),
        new_worktree: false,
    };
    let Checkout::Clone(target) = Checkout::resolve(&missing, &catalog, &routes).unwrap() else {
        panic!("Expected setup for missing checkout");
    };
    (routes, target)
}

#[test]
fn only_sending_with_access_and_a_verified_empty_file_list_starts_cloning() {
    use crate::git::{
        Purpose,
        api::{Access, Check},
    };
    let (mut routes, target) = missing_checkout();
    let plan = target.plan.as_ref().unwrap();
    let check = |ok, metadata: Option<Snapshot>| Check {
        access: Access { ok, code: None },
        status: None,
        source: metadata.map(|metadata| {
            Box::new(Review::new(
                plan.source.client.connection_id(),
                target.route.client.connection_id(),
                metadata,
            ))
        }),
    };
    let empty = || Some(snapshot(json!([])).unwrap());
    assert!(!Purpose::Send.auto_clone(&target, &check(false, empty())));
    assert!(!Purpose::Send.auto_clone(&target, &check(true, None)));
    assert!(!Purpose::Send.auto_clone(&target, &check(true, Some(source()))));
    let ready = check(true, empty());
    assert!(!Purpose::Clone.auto_clone(&target, &ready));
    assert!(!Purpose::Access.auto_clone(&target, &ready));
    assert!(!Purpose::Review.auto_clone(&target, &ready));
    assert!(Purpose::Send.auto_clone(&target, &ready));
    let (_other_routes, other) = missing_checkout();
    assert!(!Purpose::Send.auto_clone(&other, &ready));
    routes.revoke();
    assert!(!Purpose::Send.auto_clone(&target, &ready));
}

#[test]
fn unchecked_files_do_not_trigger_a_read_and_the_clone_preserves_the_reviewed_folder() {
    let (_routes, target) = missing_checkout();
    let plan = target.plan.as_ref().unwrap();
    let review = Review::new(
        plan.source.client.connection_id(),
        target.route.client.connection_id(),
        source(),
    );
    let request = CloneRequest::from_plan("job".into(), plan);
    let built = post(&target, &request, Some(&review))
        .now_or_never()
        .unwrap()
        .unwrap()
        .build()
        .unwrap();
    let body: Value = serde_json::from_slice(built.body().unwrap().as_bytes().unwrap()).unwrap();
    assert_eq!(body["homeRelativePath"], "code/site");
    assert!(body.get("envFiles").is_none());
    assert!(!body.to_string().contains(".env"));
}

#[test]
fn approved_files_still_require_verified_live_original_connections() {
    let (mut routes, target) = missing_checkout();
    let plan = target.plan.as_ref().unwrap();
    let mut review = Review::new(
        plan.source.client.connection_id(),
        target.route.client.connection_id(),
        source(),
    );
    review.set_copy(&review.snapshot.clone(), true);
    assert!(review.approval());
    let request = CloneRequest::from_plan("job".into(), plan);
    assert!(
        post(&target, &request, Some(&review))
            .now_or_never()
            .unwrap()
            .is_err()
    );
    let (_other, replacement) = missing_checkout();
    assert!(review.check(&replacement, &request).is_err());
    let another = CloneRequest::new("job".into(), "https://git.example/other", "Site");
    assert!(review.check(&target, &another).is_err());
    routes.revoke();
    assert!(review.check(&target, &request).is_err());
}
