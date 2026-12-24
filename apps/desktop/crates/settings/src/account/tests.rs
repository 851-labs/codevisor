use super::*;
use reqwest::StatusCode;

const SESSION: &[u8] = br#"{"user":{"id":"u","email":"user@example.test","name":"Sam"}}"#;

#[derive(Default)]
struct Requests {
    paths: Vec<&'static str>,
    expired: Vec<CloudSessionExpired>,
}

impl AccountContext for Requests {
    fn fetch<T: DeserializeOwned + Send + Sync + 'static>(
        &mut self,
        _: &CloudSession,
        path: &'static str,
    ) -> Lookup<T> {
        self.paths.push(path);
        pending()
    }

    fn session_expired(&mut self, event: CloudSessionExpired) {
        self.expired.push(event);
    }
}

fn login() -> CloudSession {
    CloudSession::new("https://cloud.example.test", "fixture").unwrap()
}

fn signed_in(connection: Option<Lookup<Connection>>) -> Arc<Account> {
    Arc::new(Account::new(connection, Some(login())))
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
            None,
            decode_session(SESSION),
            true,
            &mut requests,
        ));
        assert!(requests.paths.is_empty());
        assert!(requests.expired.is_empty());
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
        account.cloud.as_ref(),
        decode_session(SESSION),
        false,
        &mut requests
    ));
    assert!(requests.expired.is_empty());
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
            account.cloud.as_ref(),
            decode_session(SESSION),
            flag,
            &mut requests
        ));
        assert!(requests.paths.contains(&"auth/list-accounts"));
        assert_eq!(requests.paths.contains(&"connected-agents"), expected);
        let State::Verified(profile) = account.state() else {
            panic!("Expected a verified profile")
        };
        assert_eq!(profile.agents.is_some(), expected);
    }
}

#[test]
fn unauthorized_and_null_expire_only_the_login_that_was_checked() {
    for response in [failure(StatusCode::UNAUTHORIZED), decode_session(b" null ")] {
        let current = login();
        let account = Arc::new(Account::new(Some(server(true)), Some(current.clone())));
        let mut requests = Requests::default();
        assert!(Account::finish(
            &Arc::downgrade(&account),
            Some(&current),
            response,
            true,
            &mut requests,
        ));
        assert!(matches!(account.state(), State::Failed(Failure::Expired)));
        assert!(requests.paths.is_empty());
        let [event] = requests.expired.as_slice() else {
            panic!("Expected one Cloud session expiry")
        };
        let forwarded: CloudSessionExpired = event.clone();
        drop(account);
        assert!(forwarded.matches(&current));
        assert!(!forwarded.matches(&login()));
        assert_eq!(format!("{forwarded:?}"), "CloudSessionExpired");
    }
}

#[test]
fn transient_errors_and_ambiguous_session_bodies_are_retryable() {
    for response in [
        failure(StatusCode::SERVICE_UNAVAILABLE),
        failure(StatusCode::FORBIDDEN),
        failure(StatusCode::TOO_MANY_REQUESTS),
        decode_session(b""),
        decode_session(b" \n"),
        decode_session(b"{"),
        decode_session(b"{}"),
        decode_session(br#"{"user":null}"#),
        decode_session(br#"{"user":{"name":"Unverified"}}"#),
        decode_session(br#"{"user":{"id":" "}}"#),
        Err(anyhow::anyhow!("offline")),
    ] {
        let account = signed_in(None);
        let mut requests = Requests::default();
        assert!(Account::finish(
            &Arc::downgrade(&account),
            account.cloud.as_ref(),
            response,
            true,
            &mut requests,
        ));
        assert!(requests.paths.is_empty());
        assert!(requests.expired.is_empty());
        assert!(matches!(
            account.state(),
            State::Failed(Failure::Unavailable)
        ));
    }
}

#[test]
fn a_late_rejection_cannot_expire_a_replaced_or_cleared_login() {
    let account = signed_in(Some(server(true)));
    let replacement = login();
    let mut requests = Requests::default();
    for current in [Some(&replacement), None] {
        assert!(!Account::finish(
            &Arc::downgrade(&account),
            current,
            failure(StatusCode::UNAUTHORIZED),
            true,
            &mut requests,
        ));
        assert!(matches!(account.state(), State::Verifying));
        assert!(requests.expired.is_empty());
    }
}

#[test]
fn replacing_the_screen_retires_late_verification_and_confirmed_agent_actions() {
    let old = signed_in(Some(server(true)));
    let late = Arc::downgrade(&old);
    let fresh = Arc::new(Account::new(Some(server(true)), old.cloud.clone()));
    drop(old);

    let mut requests = Requests::default();
    for response in [decode_session(SESSION), decode_session(b"null")] {
        assert!(!Account::finish(
            &late,
            fresh.cloud.as_ref(),
            response,
            true,
            &mut requests
        ));
    }
    assert!(requests.paths.is_empty());
    assert!(requests.expired.is_empty());
    assert!(matches!(fresh.state(), State::Verifying));
    let scope = Arc::downgrade(&fresh);
    let agents = serde_json::from_value(json!({"apps":[
        {"clientId":"one/two","name":"Example"},
        {"clientId":"..","name":"Invalid"},
    ]}))
    .unwrap();
    Account::finish(
        &scope,
        fresh.cloud.as_ref(),
        decode_session(SESSION),
        true,
        &mut requests,
    );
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

#[tokio::test]
#[ignore = "requires a running development Cloud API and CODEVISOR_DESKTOP_TEST_CLOUD_PORT"]
async fn local_cloud_expiry_only_invalidates_the_login_that_was_checked() -> Result<()> {
    #[derive(serde::Deserialize)]
    struct Login {
        token: String,
    }

    let port = std::env::var("CODEVISOR_DESKTOP_TEST_CLOUD_PORT")?.parse::<u16>()?;
    ensure!(port != 0);
    let origin = format!("http://127.0.0.1:{port}");
    let http = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(15))
        .build()?;
    let login = http
        .post(format!("{origin}/dev/login"))
        .header("content-type", "application/json")
        .body("")
        .send()
        .await?
        .error_for_status()?
        .json::<Login>()
        .await?;
    let session = CloudSession::new(&origin, &login.token)?;
    let account = Arc::new(Account::new(None, Some(session.clone())));
    let verified = verify_user(account.session_request().unwrap()).await;
    session
        .request(Method::POST, "auth/sign-out")
        .header("origin", &origin)
        .header("content-type", "application/json")
        .body("{}")
        .send()
        .await?
        .error_for_status()?;
    ensure!(
        verified?.is_some(),
        "Development Cloud did not issue a session."
    );
    let after = verify_user(account.session_request().unwrap()).await;
    let mut events = Requests::default();
    assert!(Account::finish(
        &Arc::downgrade(&account),
        Some(&session),
        after,
        false,
        &mut events
    ));
    assert!(matches!(account.state(), State::Failed(Failure::Expired)));
    assert!(events.paths.is_empty());
    assert_eq!(events.expired.len(), 1);
    assert!(events.expired[0].matches(&session));
    assert!(!events.expired[0].matches(&CloudSession::new(&origin, &login.token)?));
    Ok(())
}
