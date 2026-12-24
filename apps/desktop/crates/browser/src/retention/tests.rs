use super::{Pressure, Stamp, reclaim};
use crate::navigation::{Page, Snapshot};
use futures::executor::block_on;
use std::time::{Duration, Instant};

fn candidates() -> Vec<(Stamp, u64)> {
    let last = Instant::now();
    [1, 4, 2, 3]
        .map(|age| {
            (
                Stamp {
                    hidden: last - Duration::from_secs(age),
                    session: 1,
                    activity: 2,
                },
                age,
            )
        })
        .to_vec()
}

#[test]
fn warning_skips_active_pages_and_stops_after_one_release() {
    let mut checks = Vec::new();
    let released = block_on(reclaim(
        candidates(),
        Pressure::Automatic { critical: false },
        async |age, _| {
            checks.push(age);
            age < 3
        },
    ));
    assert_eq!(checks, [4, 3, 2]);
    assert_eq!(released, 1);
}

#[test]
fn critical_pressure_walks_every_candidate_oldest_first() {
    let mut checks = Vec::new();
    let released = block_on(reclaim(
        candidates(),
        Pressure::Automatic { critical: true },
        async |age, _| {
            checks.push(age);
            age != 3
        },
    ));
    assert_eq!(checks, [4, 3, 2, 1]);
    assert_eq!(released, 3);
}

#[test]
fn only_stable_committed_pages_without_a_navigation_stack_can_be_reclaimed() {
    let mut page = Page::new(Some("https://example.org/"));
    assert!(!page.restorable());
    let settled = || Snapshot {
        url: "https://example.org/".into(),
        ..Snapshot::default()
    };
    page.apply(settled());
    assert!(page.restorable());
    page.url.set_path("next");
    assert!(!page.restorable());
    for snapshot in [
        Snapshot {
            loading: true,
            ..settled()
        },
        Snapshot {
            back: true,
            ..settled()
        },
        Snapshot {
            forward: true,
            ..settled()
        },
        Snapshot {
            url: "https://example.org/?token=secret".into(),
            ..settled()
        },
        Snapshot {
            url: "https://example.org/#access_token=abc".into(),
            ..settled()
        },
    ] {
        page.apply(snapshot);
        assert!(!page.restorable());
    }
    page.apply(settled());
    page.clear_session();
    assert!(!page.restorable());
    assert!(!Page::blank().restorable());
}
