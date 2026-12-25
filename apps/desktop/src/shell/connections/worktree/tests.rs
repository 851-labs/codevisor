use super::*;

fn attempt() -> Attempt {
    let repo = std::env::temp_dir().join("dev");
    Attempt::new(Worktree::new(repo, "dev".as_ref()).unwrap())
}

fn record(boot: &str, port: u16) -> Record {
    Record::Listening(
        Boot {
            pid: 84,
            id: boot.to_owned(),
        },
        port,
    )
}

#[test]
fn only_a_matching_worktree_can_offer_the_local_connection() {
    let temp = std::env::temp_dir();
    assert!(Worktree::new("relative".into(), "relative".as_ref()).is_none());
    assert!(Worktree::new(temp.join("dev"), "other".as_ref()).is_none());
    assert!(Worktree::new(temp.join("dev/../dev"), "dev".as_ref()).is_none());
    assert!(Worktree::new(temp.join("dev"), "dev".as_ref()).is_some());
}

#[test]
fn late_start_reuses_only_the_verified_attempt_until_explicit_retry() {
    let mut attempt = attempt();
    assert!(matches!(
        attempt.resolve(Record::Missing),
        Err(Preparation::WaitingForProcess)
    ));
    let first = attempt.resolve(record("one", 4432)).unwrap();
    let again = attempt.resolve(record("one", 4432)).unwrap();
    assert_eq!(first.connection_id(), again.connection_id());
    for changed in [record("two", 4432), record("one", 4433), Record::Missing] {
        assert!(matches!(
            attempt.resolve(changed),
            Err(Preparation::Failed(_))
        ));
    }
    attempt.retry();
    let next = attempt.resolve(record("two", 4433)).unwrap();
    assert_eq!(first.development_boot(), Some((84, "one")));
    assert_eq!(next.development_boot(), Some((84, "two")));
    assert_ne!(first.connection_id(), next.connection_id());
}

#[test]
fn the_listener_must_belong_to_the_server_that_reported_startup() {
    let mut attempt = attempt();
    let boot = Boot {
        pid: 43,
        id: "one".into(),
    };
    let waiting = Preparation::Waiting("Checking server connection".into());
    assert!(matches!(
        attempt.resolve(Record::Progress(boot.clone(), waiting)),
        Err(Preparation::Waiting(_))
    ));
    assert!(matches!(
        attempt.resolve(record("one", 5000)),
        Err(Preparation::Failed(_))
    ));
    assert!(
        attempt
            .resolve(Record::Listening(boot.clone(), 5000))
            .is_ok()
    );
    assert!(attempt.matches(&boot, 5000));
    assert!(!attempt.matches(&boot, 5001));
}
