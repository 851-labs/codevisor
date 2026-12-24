use super::*;
use crate::test_support::machine;
use serde_json::json;

fn welcome(device: &str) -> Update {
    Update::Welcome {
        machines: serde_json::from_value(json!([machine(device, 1)])).unwrap(),
        #[cfg(feature = "relay")]
        config: serde_json::from_value(
            json!({"tunnel":"on","relays":[{"url":"https://relay.example"}]}),
        )
        .unwrap(),
    }
}

fn snapshot(device: &str) -> Snapshot {
    Snapshot {
        machines: serde_json::from_value(json!([machine(device, 1)])).unwrap(),
        #[cfg(feature = "relay")]
        pins: Err(Problem::Identity),
    }
}

pub(super) fn session(user: &str) -> Session {
    Session {
        token: Token::new(format!("session-{user}")).unwrap(),
        user: User {
            id: user.into(),
            email: None,
        },
        local_machine: None,
        roster: Roster::default(),
        #[cfg(feature = "relay")]
        remotes: remote::Remotes::new(
            Arc::new(crate::test_support::identity()),
            false,
            Err(Problem::Network),
        ),
        _hub: Task::ready(()),
        hub_error: None,
        refresh: None,
        refresh_error: None,
        roster_retry: None,
    }
}

#[test]
fn external_expiry_identifies_one_login_even_when_the_same_token_is_reused() {
    let original = session("person");
    let identity = original.token.identity();
    assert!(identity.matches(&original.token.clone()));
    assert!(!identity.matches(&session("someone-else").token));
    let next = session("person");
    assert_eq!(original.token.value(), next.token.value());
    assert!(!identity.matches(&next.token));
    drop(original);
    assert!(!identity.matches(&next.token));
}

#[test]
fn selection_scope_follows_the_canonical_cloud_and_account_across_logins() {
    let origin = Origin::parse("https://Cloud.example:443/").unwrap();
    let scope = session("account-42").selection_scope(&origin);
    assert_eq!(
        scope,
        "d9e5c7d1aa72f495db9d3d13ee64087f0ae8a185f0335a64594dc9d3d84c78b4"
    );

    let mut returning = session("account-42");
    returning.token = Token::new("replacement".into()).unwrap();
    returning.user.email = Some("changed@example.com".into());
    let canonical = Origin::parse("https://cloud.example").unwrap();
    assert_eq!(returning.selection_scope(&canonical), scope);
    assert_ne!(session("account-43").selection_scope(&origin), scope);
    let other = Origin::parse("https://cloud.example:8443").unwrap();
    assert_ne!(returning.selection_scope(&other), scope);
}

#[test]
fn reconnect_restarts_interrupted_roster_verification_even_with_an_identical_welcome() {
    let mut session = session("user");
    let owner = session.token.clone();
    assert!(session.receive(welcome("new")));
    assert!(!session.receive(welcome("new")));
    assert!(!session.connection_needs_recovery());
    assert!(matches!(
        session.apply(&owner, SessionUpdate::Hub(Err(Problem::Network))),
        Effect::CloseRemotes
    ));
    assert!(session.connection_needs_recovery());
    session.refresh = Some(Task::ready(()));
    assert!(!session.connection_needs_recovery());
    assert!(session.receive(welcome("new")));
    assert!(session.hub_error.is_none());
    session.refresh = None;
    assert!(!session.connection_needs_recovery());
}

fn roster_timer(active: &mut Session, load: RosterLoad, delay: Duration) -> Arc<()> {
    let mut timer = None;
    active.roster_retry = Some(RosterRetry::schedule(load, delay, |_, owner| {
        timer = Some(owner);
        Task::ready(())
    }));
    timer.expect("expected a roster retry")
}

fn failed_refresh(active: &mut Session, problem: Problem, seconds: u64) -> Arc<()> {
    let owner = active.token.clone();
    let effect = active.apply(&owner, SessionUpdate::Refresh(Err(problem)));
    let Effect::RetryRoster { load, delay } = effect else {
        panic!("expected another roster check");
    };
    assert_eq!(delay, Duration::from_secs(seconds));
    roster_timer(active, load, delay)
}

#[test]
fn a_restored_login_retries_its_initial_roster_until_the_first_success() {
    let mut active = session("user");
    let owner = active.token.clone();
    active.refresh_error = Some(Problem::Network);
    let first = roster_timer(&mut active, RosterLoad::Initial, Duration::from_secs(4));
    assert!(matches!(
        active.apply(&owner, SessionUpdate::Hub(Ok(welcome("pending")))),
        Effect::Reconcile { refresh: false }
    ));
    assert!(active.take_roster_timer(&first));
    assert!(!active.take_roster_timer(&first));
    active.refresh = Some(Task::ready(()));
    active.apply(&owner, SessionUpdate::Hub(Err(Problem::Network)));
    assert!(active.refresh.is_some());

    let second = failed_refresh(&mut active, Problem::Http(503), 8);
    assert_eq!(
        active.destination_pending("pending"),
        cfg!(feature = "relay")
    );
    assert!(!active.take_roster_timer(&first));
    assert!(active.take_roster_timer(&second));
    assert!(matches!(
        active.apply(&owner, SessionUpdate::Refresh(Ok(snapshot("verified")))),
        Effect::Reconcile { refresh: false }
    ));
    assert!(active.roster.get("verified").is_some());
    assert!(active.refresh_error.is_none());
    assert!(!active.destination_pending("pending"));
    let later = failed_refresh(&mut active, Problem::Network, 1);
    assert!(!active.destination_pending("pending"));
    assert!(!active.take_roster_timer(&second));
    assert!(active.take_roster_timer(&later));
    active.refresh = Some(Task::ready(()));
    assert!(!active.destination_pending("pending"));
    assert!(!active.destination_pending("verified"));
}

#[test]
fn reconnect_retries_keep_the_last_roster_without_holding_up_selection() {
    let mut active = session("user");
    let owner = active.token.clone();
    active.receive(welcome("peer"));
    active.apply(&owner, SessionUpdate::Hub(Err(Problem::Network)));
    assert!(matches!(
        active.apply(&owner, SessionUpdate::Hub(Ok(welcome("peer")))),
        Effect::Reconcile { refresh: true }
    ));

    let first = failed_refresh(&mut active, Problem::Http(408), 1);
    assert!(active.connection_needs_recovery());
    assert!(active.roster.get("peer").is_some());
    assert!(!active.destination_pending("peer"));
    assert!(!active.destination_pending("missing"));
    assert!(matches!(
        active.apply(&owner, SessionUpdate::Hub(Ok(welcome("peer")))),
        Effect::Reconcile { refresh: false }
    ));
    assert!(active.take_roster_timer(&first));
    active.refresh = Some(Task::ready(()));
    assert!(!active.connection_needs_recovery());
    assert!(!active.destination_pending("missing"));

    let second = failed_refresh(&mut active, Problem::Network, 2);
    assert!(!active.take_roster_timer(&first));
    assert!(active.take_roster_timer(&second));
    assert!(matches!(
        active.apply(&owner, SessionUpdate::Refresh(Ok(snapshot("recovered")))),
        Effect::Reconcile { refresh: false }
    ));
    assert!(!active.connection_needs_recovery());
    assert!(active.roster.get("peer").is_none());
    assert!(active.roster.get("recovered").is_some());
    assert!(active.refresh_error.is_none());
    assert!(!active.take_roster_timer(&second));
    failed_refresh(&mut active, Problem::Http(503), 1);
}

#[test]
fn an_explicit_roster_refresh_replaces_the_wait_and_restarts_backoff() {
    let mut active = session("user");
    let owner = active.token.clone();
    active.refresh_error = Some(Problem::Network);
    let cancelled = roster_timer(&mut active, RosterLoad::Initial, Duration::from_secs(60));
    active.interrupt_roster_retry(Duration::ZERO);
    assert!(!active.take_roster_timer(&cancelled));
    let next = failed_refresh(&mut active, Problem::Network, 1);
    assert!(!active.take_roster_timer(&cancelled));
    assert!(active.take_roster_timer(&next));
    assert!(matches!(
        active.apply(&owner, SessionUpdate::Refresh(Err(Problem::Http(403)))),
        Effect::None
    ));
    assert!(!active.connection_needs_recovery());
}

#[test]
fn permanent_failures_do_not_wake_on_activation_or_an_unchanged_welcome() {
    for problem in [
        Problem::Http(403),
        Problem::Http(429),
        Problem::Response,
        Problem::Identity,
        Problem::Protocol,
    ] {
        let mut active = session("user");
        let owner = active.token.clone();
        active.receive(welcome("peer"));
        let timer = failed_refresh(&mut active, Problem::Network, 1);
        assert!(active.take_roster_timer(&timer));
        assert!(matches!(
            active.apply(&owner, SessionUpdate::Refresh(Err(problem))),
            Effect::None
        ));
        assert_eq!(active.refresh_error, Some(problem));
        assert!(!active.connection_needs_recovery());
        assert!(matches!(
            active.apply(&owner, SessionUpdate::Hub(Ok(welcome("peer")))),
            Effect::Reconcile { refresh: false }
        ));
        assert!(matches!(
            active.apply(&owner, SessionUpdate::Hub(Err(problem))),
            Effect::CloseRemotes
        ));
        assert!(!active.connection_needs_recovery());
    }
}

#[test]
fn a_local_device_stays_protected_while_absent_from_the_account_roster() {
    let mut session = session("current");
    session.local_machine = Some(local::LocalMachine { id: "local".into() });
    session.receive(welcome("peer"));
    assert_eq!(session.protected_local_id(), Some("local"));
    assert!(!session.is_local("local"));
    assert!(!session.is_local("peer"));

    session.receive(welcome("local"));
    assert!(session.is_local("local"));
    session.receive(Update::Change(Change::Offline("local".into())));
    assert!(session.is_local("local"));
    session.receive(Update::Change(Change::Remove("local".into())));
    assert!(!session.is_local("local"));
    assert_eq!(session.protected_local_id(), Some("local"));
}

#[test]
fn signing_out_with_a_listed_local_device_only_ends_the_session() {
    let mut session = session("current");
    session.local_machine = Some(local::LocalMachine { id: "local".into() });
    session.receive(welcome("local"));
    assert!(session.is_local("local"));

    let mut events = session.sign_out();
    assert!(matches!(events.next(), Some(AccountEvent::SignedOut)));
    assert!(events.next().is_none());
}

#[test]
fn late_updates_cannot_replace_or_expire_a_new_login_even_with_the_same_token_text() {
    let mut old = session("first");
    let stale_timer = failed_refresh(&mut old, Problem::Network, 1);
    let previous = old.token;
    for user in ["second", "first"] {
        let mut active = session(user);
        let owner = active.token.clone();
        active.apply(&owner, SessionUpdate::Hub(Ok(welcome("current"))));
        let current = failed_refresh(&mut active, Problem::Http(503), 1);
        assert!(!active.take_roster_timer(&stale_timer));
        assert!(active.take_roster_timer(&current));
        active.refresh = Some(Task::ready(()));
        let snapshot = Snapshot {
            machines: Roster::default(),
            #[cfg(feature = "relay")]
            pins: Err(Problem::Network),
        };
        for stale in [
            SessionUpdate::Hub(Ok(welcome("old"))),
            SessionUpdate::Refresh(Ok(snapshot)),
            SessionUpdate::Refresh(Err(Problem::Network)),
            SessionUpdate::Hub(Err(Problem::Expired)),
            SessionUpdate::Refresh(Err(Problem::Expired)),
        ] {
            assert!(matches!(active.apply(&previous, stale), Effect::None));
        }
        assert!(active.roster.get("current").is_some());
        assert!(active.refresh.is_some());
        assert!(matches!(
            active.apply(&owner, SessionUpdate::Refresh(Err(Problem::Expired))),
            Effect::Expired
        ));
    }
}
