use super::*;
use reqwest::StatusCode;

const SESSION: &[u8] = br#"{"user":{"id":"u","email":"user@example.test","name":"Sam"}}"#;

#[derive(Default)]
struct Requests(Vec<&'static str>);

impl CloudQueries for Requests {
    fn fetch<T: DeserializeOwned + Send + Sync + 'static>(
        &mut self,
        _: &CloudSession,
        path: &'static str,
    ) -> Lookup<T> {
        self.0.push(path);
        pending()
    }
}

fn signed_in(connection: Option<Lookup<Connection>>) -> Arc<Account> {
    let cloud = CloudSession::new("https://cloud.example.test", "fixture").unwrap();
    Arc::new(Account::new(connection, Some(cloud)))
}

fn pending<T>() -> Lookup<T> {
    Lookup {
        result: Arc::new(OnceLock::new()),
        _task: Task::ready(()),
    }
}

fn complete<T>(result: Result<T, ()>) -> Lookup<T> {
    let lookup = pending();
    assert!(lookup.result.set(result).is_ok());
    lookup
}

fn server(connected: bool) -> Lookup<Connection> {
    complete(Ok(Connection {
        connected,
        state: None,
        managed_by: None,
    }))
}

fn failure(status: StatusCode) -> Result<Option<User>> {
    Err(desktop_core::ServerError {
        status,
        message: "private response".into(),
    }
    .into())
}

#[test]
fn a_registered_machine_does_not_supply_a_desktop_cloud_session() {
    for connection in [None, Some(server(true))] {
        let account = Arc::new(Account::new(connection, None));
        assert!(account.session_request().is_none());
        assert!(matches!(account.state(), State::SignedOut));
        let mut requests = Requests::default();
        assert!(!Account::finish(
            &Arc::downgrade(&account),
            decode_session(SESSION),
            true,
            &mut requests,
        ));
        assert!(requests.0.is_empty());
    }
}

#[test]
fn a_verified_profile_is_available_before_and_after_a_failed_machine_check() {
    let account = signed_in(Some(pending()));
    let request = account.session_request().unwrap().build().unwrap();
    assert_eq!(request.method(), Method::GET);
    assert_eq!(
        request.url().as_str(),
        "https://cloud.example.test/api/auth/get-session"
    );
    assert_eq!(request.headers()[AUTHORIZATION], "Bearer fixture");
    assert!(request.headers()[AUTHORIZATION].is_sensitive());
    assert!(matches!(account.state(), State::Verifying));

    let mut requests = Requests::default();
    assert!(Account::finish(
        &Arc::downgrade(&account),
        decode_session(SESSION),
        false,
        &mut requests
    ));
    let State::Verified(profile) = account.state() else {
        panic!("Missing Cloud profile")
    };
    assert_eq!(profile.user.name.as_deref(), Some("Sam"));
    let connection = account.connection.as_ref().unwrap();
    assert!(connection.get().is_none());
    assert!(connection.result.set(Err(())).is_ok());

    let State::Verified(profile) = account.state() else {
        panic!("Machine failure hid the profile")
    };
    assert_eq!(profile.user.email.as_deref(), Some("user@example.test"));
    let linked = serde_json::from_value(json!([{"providerId":"apple"}])).unwrap();
    assert!(profile.providers.result.set(Ok(linked)).is_ok());
    let providers = profile.providers.get().unwrap().as_ref().unwrap();
    assert_eq!(Provider::names(providers).collect::<Vec<_>>(), ["Apple"]);
}

#[test]
fn linked_accounts_need_only_a_verified_session_but_agents_need_a_machine_flag() {
    for (connection, flag, expected) in [
        (None, true, false),
        (Some(server(true)), false, false),
        (Some(server(false)), true, true),
        (Some(complete(Err(()))), true, true),
    ] {
        let account = signed_in(connection);
        assert!(account.session_request().is_some());
        let scope = Arc::downgrade(&account);
        let mut requests = Requests::default();
        assert!(Account::finish(
            &scope,
            decode_session(SESSION),
            flag,
            &mut requests
        ));
        assert!(requests.0.contains(&"auth/list-accounts"));
        assert_eq!(requests.0.contains(&"connected-agents"), expected);
        let State::Verified(profile) = account.state() else {
            panic!("Expected a verified profile")
        };
        assert_eq!(profile.agents.is_some(), expected);
    }
}

#[test]
fn only_an_explicit_rejection_or_empty_session_means_expired() {
    for (response, expected) in [
        (failure(StatusCode::UNAUTHORIZED), Failure::Expired),
        (decode_session(b" null "), Failure::Expired),
        (decode_session(b" \n"), Failure::Expired),
        (
            failure(StatusCode::SERVICE_UNAVAILABLE),
            Failure::Unavailable,
        ),
        (failure(StatusCode::FORBIDDEN), Failure::Unavailable),
        (
            decode_session(br#"{"user":{"name":"Unverified"}}"#),
            Failure::Unavailable,
        ),
        (
            decode_session(br#"{"user":{"id":" "}}"#),
            Failure::Unavailable,
        ),
        (decode_session(b"{"), Failure::Unavailable),
        (Err(anyhow::anyhow!("offline")), Failure::Unavailable),
    ] {
        let account = signed_in(None);
        let mut requests = Requests::default();
        Account::finish(&Arc::downgrade(&account), response, true, &mut requests);
        assert!(requests.0.is_empty());
        assert!(matches!(account.state(), State::Failed(error) if *error == expected));
    }
}

#[test]
fn replacing_the_screen_retires_late_verification_and_confirmed_agent_actions() {
    let old = signed_in(Some(server(true)));
    let late = Arc::downgrade(&old);
    drop(old);

    let fresh = signed_in(Some(server(true)));
    let mut requests = Requests::default();
    assert!(!Account::finish(
        &late,
        decode_session(SESSION),
        true,
        &mut requests
    ));
    assert!(requests.0.is_empty());
    assert!(matches!(fresh.state(), State::Verifying));
    let scope = Arc::downgrade(&fresh);
    let agents = serde_json::from_value(json!({"apps":[
        {"clientId":"one/two","name":"Example"},
        {"clientId":"..","name":"Invalid"},
    ]}))
    .unwrap();
    Account::finish(&scope, decode_session(SESSION), true, &mut requests);
    let State::Verified(profile) = fresh.state() else {
        panic!("Expected a verified profile")
    };
    assert!(profile.providers.result.set(Err(())).is_ok());
    assert!(
        profile
            .agents
            .as_ref()
            .unwrap()
            .result
            .set(Ok(agents))
            .is_ok()
    );
    let request = Account::disconnect_request(&scope, "one/two")
        .unwrap()
        .build()
        .unwrap();
    assert_eq!(request.method(), Method::DELETE);
    assert_eq!(
        request.url().as_str(),
        "https://cloud.example.test/api/connected-agents/one%2Ftwo"
    );
    assert!(Account::disconnect_request(&scope, "..").is_none());
    assert!(Account::disconnect_request(&scope, "unknown").is_none());
    drop(fresh);
    let replacement = signed_in(Some(server(true)));
    assert!(Account::disconnect_request(&scope, "one/two").is_none());
    assert!(matches!(replacement.state(), State::Verifying));
}

#[test]
fn linked_providers_follow_swift_order_and_ignore_duplicates_and_unknown_ids() {
    let providers: Vec<Provider> = serde_json::from_value(json!([
        {"providerId":"credential"}, {"providerId":"apple"}, {"providerId":"custom"},
        {"providerId":"github"}, {"providerId":"apple"}
    ]))
    .unwrap();
    assert_eq!(
        Provider::names(&providers).collect::<Vec<_>>(),
        ["GitHub", "Apple", "Email and Password"]
    );
    assert!(Provider::names(&providers[2..3]).next().is_none());
    assert!(Provider::names(&[]).next().is_none());
}
