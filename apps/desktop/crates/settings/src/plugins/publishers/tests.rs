use super::*;

#[test]
fn cloud_writes_use_only_the_authenticated_publisher_route() {
    let session = CloudSession::new("https://cloud.example.test", "fixture").unwrap();
    let owner = Publisher::plugin("io.GitHub.Author/notes").unwrap();
    for (blocked, method) in [(true, "PUT"), (false, "DELETE")] {
        let request = session.publisher_request(&owner, blocked).build().unwrap();
        assert_eq!(request.method().as_str(), method);
        assert_eq!(
            request.url().as_str(),
            "https://cloud.example.test/api/plugins/publishers/io.github.author"
        );
        assert!(request.headers()["authorization"].is_sensitive());
        assert!(request.body().is_none());
    }
}

#[test]
fn cloud_identifiers_cannot_escape_the_publisher_route() {
    for id in [
        "",
        ".",
        "..",
        "-a",
        ".a",
        "a b",
        "a_b",
        "a/b",
        "a%2fb",
        "http://example.org",
        "a\n",
        "föo",
        "a\\b",
        "a?",
        "a#",
        &"x".repeat(201),
    ] {
        assert!(Publisher::parse(id).is_none(), "{id:?}");
    }
    assert!(Publisher::parse(&"9".repeat(200)).is_some());
    assert!(Publisher::plugin(&format!("x/{}", "x".repeat(199))).is_none());
}

#[test]
fn a_late_catalog_read_cannot_reverse_a_block_or_unblock() {
    let store = Store::default();
    let publisher = Publisher::plugin("io.GitHub.ACME/tool").unwrap();
    let pending = store.begin();
    store.confirm(&publisher, true);
    store.accept(pending, vec![]);
    assert!(store.snapshot().contains(&publisher));
    let pending = store.begin();
    store.confirm(&publisher, false);
    store.accept(pending, vec!["io.github.acme".into()]);
    assert!(!store.snapshot().contains(&publisher));
}

#[test]
fn fresh_authoritative_lists_replace_older_results_and_deduplicate_owners() {
    let store = Store::default();
    let first = store.begin();
    let last = store.begin();
    store.accept(
        last,
        vec!["foo".into(), "Bar".into(), "foo".into(), "../bad".into()],
    );
    store.accept(first, vec!["old".into()]);
    assert_eq!(
        store
            .snapshot()
            .iter()
            .map(Publisher::id)
            .collect::<Vec<_>>(),
        ["bar", "foo"]
    );
    store.accept(store.begin(), vec![]);
    assert!(store.snapshot().is_empty());
}

#[test]
fn a_new_login_has_no_previous_publishers_or_pending_actions() {
    let login = || CloudSession::new("https://cloud.example.test", "fixture").unwrap();
    let first = login();
    let owner = Publisher::plugin("dev.example/notes").unwrap();
    first.publishers.confirm(&owner, true);
    let scope = first.login_key();
    assert!(same_login(&scope, Some(&first.clone())));
    assert!(!same_login(&scope, None));
    let other = login();
    assert!(!same_login(&scope, Some(&other)));
    assert!(other.publishers.snapshot().is_empty());
}

#[test]
fn installed_actions_require_the_same_managed_catalog_plugin() {
    let mut server = super::super::tests::server();
    assert!(Installed::new(&server).is_none());
    server.catalog_id = Some("example.org/first".into());
    let installed = Installed::new(&server).unwrap();
    assert!(installed.matches(std::slice::from_ref(&server)));
    assert!(!installed.matches(&[server.clone(), server.clone()]));
    server.catalog_id = Some("example.org/second".into());
    assert!(!installed.matches(std::slice::from_ref(&server)));
    server.kind = "codevisor".into();
    assert!(Installed::new(&server).is_none());
}

#[test]
fn installed_plugins_distinguish_unknown_state_from_an_empty_block_list() {
    let store = Store::default();
    let publisher = Publisher::plugin("dev.example/notes").unwrap();
    assert_eq!(store.blocked(&publisher), None);
    let initial = store.begin();
    assert_eq!(store.blocked(&publisher), None);
    store.accept(initial, vec![]);
    assert_eq!(store.blocked(&publisher), Some(false));
    store.confirm(&publisher, true);
    assert_eq!(store.blocked(&publisher), Some(true));
}
