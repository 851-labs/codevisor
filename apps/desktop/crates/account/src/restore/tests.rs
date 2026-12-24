use super::*;

fn origin() -> Origin {
    Origin::parse("https://cloud.example").unwrap()
}

fn saved() -> Token {
    Token::new("saved-session".into()).unwrap()
}

fn begin(token: &Token) -> Restore {
    let mut restore = Restore::default();
    assert!(restore.begin(&origin(), token.clone()));
    restore
}

fn check(restore: &mut Restore, saved: &Token) -> Arc<Attempt> {
    let mut started = None;
    let server = Origin::parse("https://CLOUD.example:443/").unwrap();
    let api = Origin::parse("https://api.example").unwrap();
    restore
        .check(&server, &api, |token, owner| {
            assert!(token.same_instance(saved));
            started = Some(owner);
            Task::ready(())
        })
        .unwrap();
    started.expect("validation must start")
}

fn no_retry(_: Duration, _: Arc<Attempt>) -> Task<()> {
    panic!("unexpected automatic retry")
}

fn fail(restore: &mut Restore, owner: &Arc<Attempt>, error: Problem) -> (Duration, Retry) {
    let mut scheduled = None;
    let result = restore.complete::<()>(owner, Err(error), |delay, attempt| {
        scheduled = Some((delay, Retry::Timer(attempt)));
        Task::ready(())
    });
    assert_eq!(result, None);
    scheduled.expect("expected a retry")
}

#[test]
fn discovery_and_validation_share_capped_backoff_until_the_saved_session_is_verified() {
    let token = saved();
    let mut restore = begin(&token);
    assert!(!restore.waiting_to_retry());
    let mut wake = None;
    assert!(
        restore.discovery_failed(Problem::Network, |delay, attempt| {
            assert_eq!(delay, Duration::from_secs(1));
            wake = Some(Retry::Timer(attempt));
            Task::ready(())
        })
    );
    assert!(restore.waiting_to_retry());
    assert!(restore.retry(wake.unwrap()));
    assert!(!restore.waiting_to_retry());

    for seconds in [2, 4, 8, 16, 32, 60, 60, 60] {
        let attempt = check(&mut restore, &token);
        assert!(!restore.waiting_to_retry());
        assert!(!restore.retry(Retry::Manual));
        assert!(!restore.retry(Retry::NetworkChanged));
        let (delay, wake) = fail(&mut restore, &attempt, Problem::Http(503));
        assert!(restore.waiting_to_retry());
        assert_eq!(delay, Duration::from_secs(seconds));
        assert!(restore.retry(wake));
    }

    let owner = check(&mut restore, &token);
    assert_eq!(
        restore.complete(&owner, Ok("verified"), no_retry),
        Some(Ok("verified"))
    );
    assert_eq!(restore.complete(&owner, Ok("duplicate"), no_retry), None);
    assert!(!restore.pending());
    assert!(!restore.waiting_to_retry());
    assert!(!restore.retry(Retry::Manual));
    assert!(!restore.begin(&origin(), saved()));
}

#[test]
fn immediate_retries_reset_backoff_and_supersede_old_timers_and_rejections() {
    for trigger in [Retry::Manual, Retry::NetworkChanged] {
        let token = saved();
        let mut restore = begin(&token);
        let first = check(&mut restore, &token);
        let (_, wake) = fail(&mut restore, &first, Problem::Http(408));
        assert!(restore.retry(wake));
        let old = check(&mut restore, &token);
        let (delay, late) = fail(&mut restore, &old, Problem::Network);
        assert_eq!(delay, Duration::from_secs(2));

        assert!(restore.retry(trigger));
        let current = check(&mut restore, &token);
        for result in [Err(Problem::Expired), Ok(())] {
            assert_eq!(restore.complete(&old, result, no_retry), None);
        }
        let (delay, wake) = fail(&mut restore, &current, Problem::Network);
        assert_eq!(delay, Duration::from_secs(1));
        assert!(!restore.retry(late));
        assert!(restore.retry(wake));
    }
}

#[test]
fn only_a_rejection_during_authenticated_validation_can_end_the_saved_session() {
    let token = saved();
    let mut restore = begin(&token);
    assert!(restore.discovery_failed(Problem::Expired, no_retry));
    assert!(!restore.waiting_to_retry());
    assert!(!restore.retry(Retry::NetworkChanged));
    for error in [Problem::Response, Problem::Identity, Problem::Http(403)] {
        assert!(restore.retry(Retry::Manual));
        let owner = check(&mut restore, &token);
        assert_eq!(restore.complete::<()>(&owner, Err(error), no_retry), None);
        assert!(!restore.waiting_to_retry());
        assert!(!restore.retry(Retry::NetworkChanged));
    }

    assert!(restore.retry(Retry::Manual));
    let owner = check(&mut restore, &token);
    assert_eq!(
        restore.complete::<()>(&owner, Err(Problem::Expired), no_retry),
        Some(Err(Problem::Expired))
    );
    assert!(!restore.pending());
    assert!(!restore.retry(Retry::Manual));
}

#[test]
fn cancelling_any_launch_phase_invalidates_late_credentials_checks_and_timers() {
    let token = saved();
    let mut restore = Restore::default();
    restore.cancel();
    assert!(!restore.begin(&origin(), token.clone()));

    let mut restore = begin(&token);
    assert!(!restore.begin(&origin(), saved()));
    assert!(restore.cancel());
    restore
        .check(&origin(), &origin(), |_, _| panic!("used cancelled token"))
        .unwrap();
    assert!(!restore.discovery_failed(Problem::Network, no_retry));

    let mut restore = begin(&token);
    let owner = check(&mut restore, &token);
    assert!(restore.cancel());
    for result in [Ok(()), Err(Problem::Expired), Err(Problem::Network)] {
        assert_eq!(restore.complete(&owner, result, no_retry), None);
    }

    let mut restore = begin(&token);
    let owner = check(&mut restore, &token);
    let (_, wake) = fail(&mut restore, &owner, Problem::Network);
    assert!(restore.cancel());
    assert!(!restore.waiting_to_retry());
    assert!(!restore.retry(wake));
    assert!(!restore.retry(Retry::Manual));
    assert!(!restore.begin(&origin(), saved()));
}

#[test]
fn a_saved_token_never_reaches_another_discovery_origin_or_a_local_endpoint() {
    let local = Origin::parse("https://localhost:443").unwrap();
    assert!(!Restore::default().begin(&local, saved()));
    for (server, api) in [
        (Origin::parse("https://other.example").unwrap(), origin()),
        (
            Origin::parse("https://cloud.example:8443").unwrap(),
            origin(),
        ),
        (origin(), local),
    ] {
        let mut restore = begin(&saved());
        assert_eq!(
            restore.check(&server, &api, |_, _| panic!("credential crossed origins")),
            Err(Problem::Origin)
        );
        assert!(!restore.retry(Retry::Manual));
    }
}

#[test]
fn validation_retries_stay_on_the_original_split_api_endpoint() {
    for changed in [
        "https://api.example:8443",
        "https://other.example",
        "https://cloud.example",
    ] {
        let token = saved();
        let mut restore = begin(&token);
        let first = check(&mut restore, &token);
        let (_, wake) = fail(&mut restore, &first, Problem::Network);
        assert!(restore.retry(wake));
        let api = Origin::parse(changed).unwrap();
        assert_eq!(
            restore.check(&origin(), &api, |_, _| panic!("sent token to a new API")),
            Err(Problem::Origin)
        );
    }
}
