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

fn session(user: &str) -> Session {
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
    }
}

#[test]
fn reconnect_restarts_interrupted_roster_verification_even_with_an_identical_welcome() {
    let mut session = session("user");
    let owner = session.token.clone();
    assert!(session.receive(welcome("new")));
    assert!(!session.receive(welcome("new")));
    assert!(matches!(
        session.apply(&owner, SessionUpdate::Hub(Err(Problem::Network))),
        Effect::CloseRemotes
    ));
    assert!(session.receive(welcome("new")));
    assert!(session.hub_error.is_none());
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
    let previous = session("first").token;
    for user in ["second", "first"] {
        let mut active = session(user);
        let owner = active.token.clone();
        active.apply(&owner, SessionUpdate::Hub(Ok(welcome("current"))));
        active.refresh = Some(Task::ready(()));
        let snapshot = Snapshot {
            machines: Roster::default(),
            #[cfg(feature = "relay")]
            pins: Err(Problem::Network),
        };
        for stale in [
            SessionUpdate::Hub(Ok(welcome("old"))),
            SessionUpdate::Refresh(Ok(snapshot)),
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
