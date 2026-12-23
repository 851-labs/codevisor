use super::*;
use crate::test_support::machine;
use serde_json::json;

fn welcome() -> Update {
    Update::Welcome {
        machines: serde_json::from_value(json!([machine("new", 1)])).unwrap(),
        #[cfg(feature = "relay")]
        config: serde_json::from_value(
            json!({"tunnel":"on","relays":[{"url":"https://relay.example"}]}),
        )
        .unwrap(),
    }
}

#[test]
fn reconnect_restarts_interrupted_roster_verification_even_with_an_identical_welcome() {
    let mut session = Session {
        token: Token::new("fake-session".into()).unwrap(),
        user: User {
            id: "user".into(),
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
    };
    assert!(session.receive(welcome()));
    assert!(!session.receive(welcome()));
    session.hub_error = Some(Problem::Network);
    assert!(session.receive(welcome()));
    assert!(session.hub_error.is_none());
}
