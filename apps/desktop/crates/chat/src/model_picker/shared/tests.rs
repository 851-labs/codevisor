use super::{Catalog, Directories, MAX_DIRECTORIES, Query, Scope};
use serde_json::json;
use std::{
    cell::Cell,
    sync::Arc,
    time::{Duration, Instant},
};

fn query() -> Query {
    Query {
        cwd: Some("/project".into()),
        account: Some(("test".into(), "active".into())),
        harness: None,
    }
}

fn response(account: &str, failed: bool) -> Catalog {
    serde_json::from_value(json!({
        "harnesses":[{
            "harness":{"id":"test","enabled":true,"auth":{"activeAccountId":account}},
            "configOptions":[{"id":"model","name":"Model","currentValue":"m",
                "options":[{"name":"Selected model","value":"m"}]}],
            "inspectionFailed":failed
        }]
    }))
    .unwrap()
}

#[test]
fn only_fresh_chats_request_the_directory_catalog_for_alternative_harnesses() {
    let mut scope = Scope {
        cwd: "/project".into(),
        harness: "test".into(),
        account: Some("active".into()),
        selections: Default::default(),
        fresh: true,
    };
    assert!(Query::chat(&scope).unwrap() == query());
    scope.account = None;
    assert!(Query::chat(&scope).unwrap().account.is_none());
    scope.selections.insert("model".into(), "selected".into());
    assert!(Query::chat(&scope).is_some());
    assert!(
        scope
            .path()
            .contains("harnessId=test&config.model=selected")
    );
    scope.selections.clear();
    scope.fresh = false;
    assert!(Query::chat(&scope).is_none());
}

#[test]
fn a_model_specific_response_wins_over_directory_defaults_for_its_harness() {
    let mut scoped = response("active", false);
    scoped.harnesses[0].config_options[0].current_value = "chosen".into();
    let mut general = response("active", false);
    let mut other = general.harnesses[0].clone();
    other.harness.id = "alternate".into();
    general.harnesses.push(other);
    general.validated_at = Some(Instant::now() - Duration::from_secs(30));
    let time = general.validated_at;
    scoped.include_other_harnesses(general, "test");
    assert_eq!(scoped.harnesses.len(), 2);
    assert_eq!(
        scoped.harnesses[0].config_options[0].current_value,
        "chosen"
    );
    assert_eq!(scoped.harnesses[1].harness.id, "alternate");
    assert_eq!(scoped.validated_at, time);
}

#[tokio::test]
async fn concurrent_and_warm_reads_share_one_inspection_and_isolate_edits() {
    let mut cache = Directories::default();
    let mut lookups = Vec::new();
    for _ in 0..6 {
        lookups.push(cache.lookup(query()));
    }
    let count = Cell::new(0);
    let load = || async {
        count.set(count.get() + 1);
        tokio::task::yield_now().await;
        Ok(response("active", false))
    };
    let (a, b) = tokio::join!(lookups[0].read(load()), lookups[1].read(load()));
    let mut a = a.unwrap();
    a.harnesses.clear();
    assert!(b.unwrap().has_models());
    for lookup in &lookups[2..] {
        assert!(lookup.read(load()).await.unwrap().has_models());
    }
    let warm = cache.lookup(query()).read(load()).await.unwrap();
    assert!(warm.has_models());
    assert_eq!(count.get(), 1);
}

#[test]
fn no_reuse_between_connections_folders_harnesses_or_accounts() {
    let mut cache = Directories::default();
    let initial = cache.lookup(query());
    for other in [
        Query {
            cwd: None,
            ..query()
        },
        Query {
            cwd: Some("/Project".into()),
            ..query()
        },
        Query {
            account: None,
            ..query()
        },
        Query {
            account: Some(("test".into(), "other".into())),
            ..query()
        },
        Query {
            account: Some(("other".into(), "active".into())),
            ..query()
        },
    ] {
        assert!(!Arc::ptr_eq(&initial, &cache.lookup(other)));
    }
    let mut second = Directories::default();
    assert!(!Arc::ptr_eq(&initial, &second.lookup(query())));
    assert!(Arc::ptr_eq(&initial, &cache.lookup(query())));
}

#[tokio::test]
async fn a_failed_or_incomplete_discovery_is_not_remembered() {
    let mut cache = Directories::default();
    for result in [
        Err(anyhow::anyhow!("unreachable")),
        Ok(Catalog::default()),
        Ok(response("active", true)),
        Ok(response("replacement", false)),
    ] {
        let entry = cache.lookup(query());
        let _ = entry.read(std::future::ready(result)).await;
        assert!(!Arc::ptr_eq(&entry, &cache.lookup(query())));
    }
}

#[tokio::test]
async fn invalidating_a_pending_read_skips_the_network_entirely() {
    let mut cache = Directories::default();
    let first = cache.lookup(query());
    cache.invalidate();
    let result = first
        .read(async { panic!("Retired connections must not fetch models") })
        .await;
    assert!(result.is_err());
}

#[tokio::test]
async fn late_success_after_invalidation_cannot_replace_a_fresh_catalog() {
    let mut cache = Directories::default();
    let first = cache.lookup(query());
    let result = first
        .read(async {
            cache.invalidate();
            Ok(response("active", false))
        })
        .await
        .unwrap();
    assert!(!result.current());
    assert!(result.stale());
    let next = cache.lookup(query());
    assert!(!Arc::ptr_eq(&first, &next));
    let catalog = next
        .read(async { Ok(response("active", false)) })
        .await
        .unwrap();
    assert!(catalog.current());
    drop(cache);
    assert!(!catalog.current());
}

#[tokio::test]
async fn cancelling_a_consumer_leaves_the_next_reader_able_to_finish() {
    let mut cache = Directories::default();
    let first = cache.lookup(query());
    tokio::select! {
        biased;
        _ = first.read(std::future::pending()) => panic!("inspection was expected to wait"),
        _ = std::future::ready(()) => {}
    }
    let second = cache.lookup(query());
    assert!(Arc::ptr_eq(&first, &second));
    assert!(
        second
            .read(async { Ok(response("active", false)) })
            .await
            .unwrap()
            .has_models()
    );
}

#[test]
fn warm_reads_do_not_extend_a_catalogs_five_minute_lifetime() {
    let mut cache = Directories::default();
    let entry = cache.lookup(query());
    let mut data = response("active", false);
    data.validated_at = Some(Instant::now() - Duration::from_secs(301));
    let mut view = Catalog::default();
    view.refresh(data.clone());
    assert!(view.stale());
    entry.response.set(Ok(data)).unwrap();
    assert!(!Arc::ptr_eq(&entry, &cache.lookup(query())));
}

#[test]
fn revisiting_a_directory_keeps_it_when_the_bound_is_reached() {
    let mut cache = Directories::default();
    let entries = (0..MAX_DIRECTORIES)
        .map(|i| {
            cache.lookup(Query {
                cwd: Some(format!("/{i}")),
                ..query()
            })
        })
        .collect::<Vec<_>>();
    let recent = cache.lookup(Query {
        cwd: Some("/0".into()),
        ..query()
    });
    cache.lookup(query());
    assert_eq!(cache.entries.len(), MAX_DIRECTORIES);
    assert!(
        cache
            .entries
            .iter()
            .any(|entry| Arc::ptr_eq(entry, &recent))
    );
    assert!(
        !cache
            .entries
            .iter()
            .any(|entry| Arc::ptr_eq(entry, &entries[1]))
    );
}

#[test]
fn a_partial_list_is_used_only_for_its_one_available_preferred_model() {
    let key = ("test".to_owned(), "m".to_owned());
    let preferred = Query {
        harness: Some("test".into()),
        account: None,
        ..query()
    };
    let mut catalog = response("active", false);
    catalog.validated_at = Some(Instant::now());
    assert!(preferred.reusable(&catalog));
    let other = Query {
        harness: Some("other".into()),
        account: None,
        ..query()
    };
    assert!(!other.reusable(&catalog));
    assert!(catalog.find(&key).is_some());
    catalog.harnesses.push(catalog.harnesses[0].clone());
    assert!(!preferred.reusable(&catalog));
}

#[test]
fn warm_or_loading_directories_win_over_a_preference_only_in_the_same_scope() {
    let mut cache = Directories::default();
    let dir = Some("/project");
    let scoped = cache.preferred(dir, "test").unwrap();
    assert_eq!(scoped.harness.as_deref(), Some("test"));
    assert_eq!(scoped.cwd.as_deref(), dir);
    assert!(scoped.account.is_none());
    assert!(cache.preferred(dir, " ").is_none());
    assert!(cache.preferred(dir, "bad\nid").is_none());
    let _scoped = cache.lookup(scoped);
    let _chat = cache.lookup(query());
    assert!(cache.preferred(dir, "test").is_some());
    let full = cache.lookup(Query::directory(dir));
    assert!(cache.preferred(dir, "test").is_none());
    assert!(cache.preferred(None, "test").is_some());
    drop(full);
    assert!(cache.preferred(dir, "test").is_some());
    let full = cache.lookup(Query::directory(dir));
    let mut good = response("active", false);
    good.validated_at = Some(Instant::now());
    full.response.set(Ok(good)).unwrap();
    drop(full);
    assert!(cache.preferred(dir, "test").is_none());
    cache.invalidate();
    assert!(cache.preferred(dir, "test").is_some());
}

#[tokio::test]
async fn scoped_discovery_never_supplies_a_full_menu_or_accepts_a_missing_model() {
    let mut cache = Directories::default();
    let query = cache.preferred(None, "test").unwrap();
    let first = cache.lookup(query);
    let key = ("test".to_owned(), "m".to_owned());
    let single = first
        .read(async { Ok(response("active", false)) })
        .await
        .unwrap();
    assert!(single.preferred_only());
    assert!(single.matches_preference(&key));
    assert!(!single.matches_preference(&("test".into(), "gone".into())));
    assert!(!single.matches_preference(&("other".into(), "m".into())));
    assert!(!response("active", true).matches_preference(&key));
    let all = cache.lookup(Query::directory(None));
    let full = all
        .read(async { Ok(response("active", false)) })
        .await
        .unwrap();
    assert!(!full.preferred_only());
    assert!(full.current());
    cache.invalidate();
    assert!(!single.current());
    assert!(!full.current());
}

#[test]
fn expanding_reuses_scoped_settings_only_under_the_same_account_and_capabilities() {
    let prior = response("a", false);
    let model = prior.current_model("test").unwrap();
    assert!(prior.retains_settings(&response("a", false), &model));
    assert!(!prior.retains_settings(&response("b", false), &model));
    assert!(!prior.retains_settings(&response("a", true), &model));
    assert!(!prior.retains_settings(&Catalog::default(), &model));
    let mut next = response("a", false);
    next.harnesses[0].supports_goals = true;
    assert!(!prior.retains_settings(&next, &model));
    next.harnesses[0].supports_goals = false;
    next.harnesses[0].config_options[0].current_value.clear();
    assert!(!prior.retains_settings(&next, &model));
}

#[tokio::test]
async fn shared_read_errors_retain_their_http_status_for_automatic_recovery() {
    for status in [
        reqwest::StatusCode::SERVICE_UNAVAILABLE,
        reqwest::StatusCode::UNAUTHORIZED,
    ] {
        let mut cache = Directories::default();
        let lookup = cache.lookup(query());
        for _ in 0..2 {
            let error = lookup
                .read(async {
                    Err(desktop_core::ServerError {
                        status,
                        message: "Unavailable".into(),
                    }
                    .into())
                })
                .await
                .unwrap_err();
            assert_eq!(
                error
                    .chain()
                    .find_map(|e| e.downcast_ref::<desktop_core::ServerError>())
                    .map(|e| e.status),
                Some(status)
            );
        }
    }
}
