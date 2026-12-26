use super::{
    LocalNetwork, ServerStatus,
    permission::{Decision, Reading, SETTLE},
};

fn network(choice: Option<bool>, relay: bool) -> LocalNetwork {
    LocalNetwork { choice, relay }
}

#[test]
fn a_visible_lan_row_probes_only_an_enabled_app() {
    assert!(!network(None, true).check_app());
    assert!(!network(Some(false), true).check_app());
    assert!(!network(Some(true), false).check_app());
    assert!(network(Some(true), true).check_app());
}

#[test]
fn permission_guidance_names_only_the_blocked_processes() {
    let enabled = network(Some(true), true);
    let app = Some("Rust Worktree");
    for (has_server, status, denied, names) in [
        (true, ServerStatus::Normal, None, None),
        (false, ServerStatus::Normal, app, app),
        (true, ServerStatus::Normal, app, app),
        (true, ServerStatus::Unconfirmed, app, app),
        (true, ServerStatus::Denied, None, Some("node")),
        (
            true,
            ServerStatus::Denied,
            app,
            Some("Rust Worktree and node"),
        ),
        (false, ServerStatus::Denied, app, app),
        (false, ServerStatus::Denied, None, None),
    ] {
        let warning = enabled.blocked(has_server, status, denied);
        assert_eq!(warning.as_deref(), names);
    }
    for choice in [None, Some(false)] {
        assert_eq!(
            network(choice, true).blocked(true, ServerStatus::Denied, app),
            None
        );
    }
    assert_eq!(
        network(Some(true), false)
            .blocked(true, ServerStatus::Denied, app)
            .as_deref(),
        Some("node")
    );
}

#[test]
fn a_brief_denial_or_an_unavailable_network_does_not_become_a_warning() {
    let mut state = Decision::default();
    let now = std::time::Instant::now();
    assert_eq!(state.observe(Reading::Denied, now), Some(now + SETTLE));
    assert!(!state.blocked(now));
    assert!(!state.blocked(now + SETTLE / 2));
    assert_eq!(state.observe(Reading::Allowed, now + SETTLE / 2), None);
    assert!(!state.blocked(now + SETTLE));
    assert_eq!(
        state.observe(Reading::Denied, now + SETTLE),
        Some(now + SETTLE * 2)
    );
    assert!(state.blocked(now + SETTLE * 2));
    assert_eq!(state.observe(Reading::Unavailable, now + SETTLE * 2), None);
    assert!(!state.blocked(now + SETTLE * 3));
}

#[test]
fn a_denial_after_a_recovery_has_its_own_settling_period() {
    let mut state = Decision::default();
    let start = std::time::Instant::now();
    state.observe(Reading::Denied, start);
    let confirmed = start + SETTLE;
    assert!(state.blocked(confirmed));
    state.observe(Reading::Allowed, confirmed);
    state.observe(Reading::Denied, confirmed);
    assert!(!state.blocked(confirmed + SETTLE / 2));
    assert!(state.blocked(confirmed + SETTLE));
}
