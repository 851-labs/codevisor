use super::*;

fn channel() -> (WorktreeProgress, watch::Receiver<Snapshot>) {
    let (tx, rx) = watch::channel(Snapshot::default());
    (WorktreeProgress(tx), rx)
}

#[test]
fn early_return_does_not_report_a_worktree_failure_before_setup() {
    let (job, snapshot) = channel();
    job.append("too early");
    drop(job);
    assert!(snapshot.borrow().stage == Stage::Waiting);
    assert_eq!(snapshot.borrow().log.len(), 0);
}

#[test]
fn fast_completion_preserves_all_lines_without_a_ui_poll() {
    let (job, snapshot) = channel();
    job.start();
    job.append("Preparing");
    job.append("New branch");
    job.succeeded();
    let final_state = snapshot.borrow();
    assert!(matches!(final_state.stage, Stage::Complete(_)));
    assert_eq!(final_state.log.text(), "Preparing\nNew branch");
    assert!(!final_state.stage.disclose(Stage::Waiting, true));
}

#[test]
fn confirmed_failure_expands_once_and_never_mixes_with_a_retry() {
    let (first, failed) = channel();
    let (next, retry) = channel();
    first.start();
    first.append("stopped");
    next.start();
    next.append("resuming");
    assert_eq!(first.failed("stopped"), "stopped");
    assert_eq!(failed.borrow().log.text(), "stopped");
    let failure = failed.borrow().stage;
    assert!(failure.disclose(Stage::Waiting, false));
    assert!(!failure.disclose(failure, false));
    assert_eq!(failure.title(), "Could not set up worktree");
    assert!(matches!(retry.borrow().stage, Stage::Running(_)));
    assert_eq!(retry.borrow().log.text(), "resuming");
}

#[test]
fn transport_error_cannot_claim_the_server_rolled_back() {
    let (job, snapshot) = channel();
    job.start();
    job.append("creating branch");
    drop(job);
    let state = snapshot.borrow().stage;
    assert!(state == Stage::Interrupted);
    assert!(state.disclose(Stage::Waiting, false));
    assert_eq!(state.title(), "Couldn’t confirm worktree setup");
}

#[test]
fn elapsed_and_completed_labels_match_persisted_worktree_rows() {
    assert_eq!(
        super::super::title("worktree.setup", "running", 1_990.),
        "Setting up worktree…  1s"
    );
    assert_eq!(
        Stage::Complete(Duration::from_millis(59900)).title(),
        "Set up worktree in 1m 0s"
    );
    assert_eq!(
        Stage::Complete(Duration::from_millis(398)).title(),
        "Set up worktree in a moment"
    );
}

#[test]
fn tail_caps_preserve_recent_utf8_and_report_discarded_lines() {
    let (job, snapshot) = channel();
    job.start();
    for index in 0..300 {
        job.append(&index.to_string());
    }
    assert_eq!(snapshot.borrow().log.omitted, 44);
    assert!(snapshot.borrow().log.text().starts_with("44\n45\n"));
    let long = "🦐".repeat(4096);
    for _ in 0..40 {
        job.append(&long);
    }
    job.append("last");
    job.failed("last");
    let state = snapshot.borrow();
    let first = state.log.lines().next().unwrap();
    assert!(first.ends_with('…') && first.len() <= 8192);
    assert!(state.log.len() <= 33);
    assert!(state.log.text().ends_with("\nlast"));
    assert_eq!(state.log.omitted + state.log.len(), 341);
}

#[test]
fn empty_and_terminal_control_sequences_do_not_become_labels() {
    assert_eq!(
        log::plain("\u{1b}[1;32mready\u{1b}[0m\u{202e}\u{7}").as_deref(),
        Some("ready")
    );
    assert_eq!(log::plain("\tA\nB\u{2028}C").as_deref(), Some("    A B C"));
    assert!(log::plain("\u{1b}[0m\n").is_none());
}

#[test]
fn git_failure_does_not_duplicate_output_or_push_retry_offscreen() {
    let (job, snapshot) = channel();
    job.start();
    job.append("initial");
    job.append("fatal: invalid branch");
    job.append("Rolled back");
    assert_eq!(
        job.failed("initial\nfatal: invalid branch\n"),
        "fatal: invalid branch"
    );
    assert_eq!(
        snapshot.borrow().log.text(),
        "initial\nfatal: invalid branch\nRolled back"
    );
}

#[test]
fn missed_output_uses_the_server_message_for_diagnostics_with_a_short_summary() {
    let (job, snapshot) = channel();
    job.start();
    let reason = "問題".repeat(60);
    let line = job.failed(&format!("reading repo\n\u{1b}[1m{reason}\u{1b}[0m\n\n"));
    assert!(line.ends_with('…') && line.len() <= 243);
    assert_eq!(
        snapshot.borrow().log.text(),
        format!("reading repo\n{reason}")
    );
}

#[test]
fn terminal_hyperlinks_are_only_plain_text() {
    assert_eq!(
        log::plain("\u{1b}]8;;https://example.invalid\u{1b}\\repo\u{1b}]8;;\u{7}").as_deref(),
        Some("repo")
    );
}
