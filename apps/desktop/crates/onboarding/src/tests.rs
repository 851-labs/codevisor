use super::*;
use crate::setup::{Question, Submission};
use desktop_core::Client;
use serde_json::{Value, json};
use std::time::Duration;

mod questions;

fn local() -> Client {
    Client::new("http://localhost", None).unwrap()
}

fn status(payload: Value) -> FirstRunStatus {
    serde_json::from_value(payload).unwrap()
}

fn asking(ids: &[&str]) -> FirstRunStatus {
    let folders = ids
        .iter()
        .map(|id| {
            json!({
                "id": id, "name": "Work", "path": "/example/work", "projects": ["One", "Two"]
            })
        })
        .collect::<Vec<_>>();
    status(json!({"state":"done", "folders":folders, "claudeCodeLogin":{}}))
}

#[test]
fn only_welcome_with_an_installed_server_can_start_one_on_return() {
    let mut local = Screen::LocalWelcome(Account::Unavailable);
    assert!(matches!(
        local.default_action(),
        Some(OnboardingEvent::StartLocal)
    ));
    assert!(matches!(
        local.escape_action(1),
        Some(OnboardingEvent::Dismiss)
    ));
    let remote = Screen::Welcome(Account::SignedIn);
    assert!(matches!(
        remote.default_action(),
        Some(OnboardingEvent::Connect)
    ));
}

#[test]
fn first_run_distinguishes_profile_history_from_new_server_work() {
    assert!(Screen::first_run(true, Account::SignedIn).is_none());
    let welcome = Screen::first_run(false, Account::Unavailable).unwrap();
    assert!(matches!(
        welcome.default_action(),
        Some(OnboardingEvent::Connect)
    ));

    for (payload, new_install) in [
        (json!({"state":"notApplicable"}), false),
        (json!({"state":"done"}), false),
        (json!({"state":"done","harnesses":[]}), true),
        (json!({"state":"running"}), true),
        (json!({"state":"failed"}), true),
    ] {
        assert_eq!(status(payload).is_new_install(), new_install);
    }
    let pending = asking(&[]);
    assert!(Setup::if_needed(&local(), "Test", pending, Step::Done).is_some());
    let remote = Client::new("https://remote.example.test", None).unwrap();
    assert!(Setup::if_needed(&remote, "Remote", asking(&[]), Step::Done).is_none());
}

#[test]
fn missing_git_pauses_progress_and_prevents_hidden_question_shortcuts() {
    let status = status(json!({"state":"done","harnesses":[],"claudeCodeLogin":{}}));
    let mut setup = Setup::waiting_for_git(&local(), "Local", status.clone(), Step::Done);
    assert!(setup.git_required());
    assert!(setup.question().is_none());
    assert_eq!(setup.advance(Duration::from_secs(60), false), None);
    assert_eq!(setup.phase(), Phase::Paused);
    assert!(!setup.ready());
    let mut screen = Screen::from(setup);
    assert!(screen.escape_action(0).is_none());
    assert!(screen.default_action().is_none());

    let remote = Client::new("https://remote.example.test", None).unwrap();
    let setup = Setup::waiting_for_git(&remote, "Remote", status, Step::Done);
    assert!(!setup.git_required());
    assert!(setup.ready());
    let setup = Setup::waiting_for_git(&local(), "Existing", asking(&[]), Step::Done);
    assert!(matches!(setup.question(), Some(Question::ClaudeCode(_))));
}

#[test]
fn progress_reveals_in_order_and_late_status_cannot_undo_completion() {
    let ms = Duration::from_millis;
    let client = local();
    let mut setup = Setup::new(
        &client,
        "Test",
        status(json!({"state":"running"})),
        Step::Done,
    );
    assert_eq!(
        setup.rows().map(|row| row.state),
        [Some(Step::Running), None, None]
    );
    let scanning = status(json!({"state":"running","harnesses":[{"id":"one","name":"One"}]}));
    setup.update(scanning.clone());
    assert_eq!(setup.advance(ms(0), false), Some(ms(140)));
    assert_eq!(setup.advance(ms(139), false), Some(ms(1)));
    assert!(setup.rows()[0].found.is_empty());
    setup.advance(ms(140), false);
    assert_eq!(setup.rows()[0].found[0].name, "One");
    assert_eq!(
        setup.rows().map(|row| row.state),
        [Some(Step::Done), Some(Step::Running), None]
    );
    assert!(!setup.ready());
    setup.update(status(json!({
        "state":"done", "harnesses":[{"id":"one","name":"One"}],
        "projects":[{"id":"test","name":"Sample"}]
    })));
    assert_eq!(setup.advance(ms(140), false), Some(ms(140)));
    setup.advance(ms(279), false);
    assert!(setup.rows()[1].found.is_empty());
    assert_eq!(setup.rows()[2].state, None);
    assert_eq!(setup.advance(ms(280), false), Some(ms(400)));
    assert!(setup.ready());
    setup.update(scanning);
    assert_eq!(setup.advance(ms(679), false), Some(ms(1)));
    assert_eq!(setup.phase(), Phase::Settling);
    assert_eq!(setup.advance(ms(680), false), None);
    assert_eq!(setup.rows()[1].found[0].name, "Sample");
    assert!(
        matches!(Screen::from(setup).default_action(), Some(OnboardingEvent::GetStarted(id)) if id == client.connection_id())
    );
}

#[test]
fn existing_servers_can_reopen_with_catalog_results_without_an_import() {
    let client = local();
    let mut setup = Setup::existing(
        &client,
        "Server",
        vec!["Agent".into()],
        vec!["Work".into()],
        Step::Failed,
    );
    assert_eq!(setup.rows()[0].found[0].name, "Agent");
    assert_eq!(setup.rows()[1].found[0].name, "Work");
    assert!(!setup.ready());
    assert_eq!(setup.phase(), Phase::Failed(progress::Kind::Models));
    setup.models = Step::Running;
    setup.advance(Duration::from_secs(1), false);
    assert_eq!(setup.rows()[2].state, Some(Step::Running));
    assert_eq!(setup.phase(), Phase::Working);
    setup.models = Step::Skipped;
    assert_eq!(setup.advance(Duration::from_secs(2), true), None);
    assert_eq!(setup.phase(), Phase::Ready);
    assert!(setup.ready());
}

#[test]
fn local_data_failure_never_offers_continue_and_return_only_retries() {
    for stage in [
        FailureStage::LocalData,
        FailureStage::Server,
        FailureStage::DataUpgrade,
    ] {
        let mut screen = Screen::Failure {
            stage,
            message: "Private diagnostic".into(),
        };
        assert!(
            matches!(screen.default_action(), Some(OnboardingEvent::TryAgain(actual)) if actual == stage)
        );
        assert!(screen.escape_action(0).is_none());
        match stage.secondary() {
            OnboardingEvent::ContinueAnyway(actual) => {
                assert_ne!(stage, FailureStage::LocalData);
                assert_eq!(actual, stage);
            }
            OnboardingEvent::ShowDataFolder => assert_eq!(stage, FailureStage::LocalData),
            _ => panic!("unexpected recovery"),
        }
    }
}

#[test]
fn a_failed_status_check_retries_setup_on_the_same_connection() {
    let connection = local().connection_id();
    let screen = Screen::SetupUnavailable(connection);
    assert!(
        matches!(screen.default_action(), Some(OnboardingEvent::RefreshSetup(id)) if id == connection)
    );
}

#[test]
fn folder_answer_waits_for_removal_and_ignores_replays_before_claude() {
    let client = local();
    let initial = asking(&["documents", "downloads"]);
    let mut setup = Setup::new(&client, "Test", initial.clone(), Step::Done);
    assert_eq!(setup.position(), (1, 2));
    assert!(
        setup
            .answer(Choice::ClaudeCode(LoginChoice::Transfer), 0)
            .is_none()
    );
    let choice = setup.question().unwrap().decline();
    let answer = setup.answer(choice.clone(), 1).unwrap();
    assert_eq!(
        answer.request(&client).unwrap(),
        (
            "/v1/first-run/folders/documents".into(),
            json!({"access":"decline"})
        )
    );
    setup.finish(&answer, Ok(initial.clone()));
    assert!(setup.busy());
    assert!(setup.answer(choice, 2).is_none());

    setup.update(asking(&["downloads"]));
    setup.update(initial);
    assert_eq!(setup.position(), (2, 2));
    assert!(matches!(setup.question(), Some(Question::Folder(folder)) if folder.id == "downloads"));
    let next = setup
        .answer(setup.question().unwrap().decline(), 3)
        .unwrap();
    setup.update(asking(&[]));
    setup.finish(&next, Err("Late result".into()));
    assert!(matches!(setup.question(), Some(Question::ClaudeCode(_))));
    assert!(matches!(setup.submission, Submission::Idle));
    assert!(!setup.ready());
}

#[test]
fn local_consent_is_bound_to_one_connection_and_one_encoded_folder() {
    let client = local();
    let id = "volume:dev /+?#";
    let mut setup = Setup::new(&client, "Test", asking(&["..", id]), Step::Done);
    let answer = setup
        .answer(
            Choice::Folder {
                id: id.into(),
                access: Access::Allow,
            },
            0,
        )
        .unwrap();
    assert_eq!(
        answer.request(&client).unwrap(),
        (
            "/v1/first-run/folders/volume%3Adev%20%2F%2B%3F%23".into(),
            json!({"access":"allow"})
        )
    );
    assert!(answer.request(&local()).is_err());
    for remote in [
        Client::new("https://remote.example.test", None).unwrap(),
        Client::remote("http://127.0.0.1:1234", "fixture".into()).unwrap(),
    ] {
        let mut setup = Setup::new(&remote, "Remote", asking(&[id]), Step::Done);
        assert!(setup.question().is_none());
        setup.update(asking(&["late"]));
        assert!(setup.question().is_none());
        assert!(setup.ready());
    }
}

#[test]
fn failed_transfer_allows_an_explicit_alternative_and_never_posts_identity() {
    let client = local();
    let offer = status(json!({"state":"done","claudeCodeLogin":{"email":"test@example.test"}}));
    let mut setup = Setup::new(&client, "Test", offer.clone(), Step::Done);
    let transfer = setup
        .answer(Choice::ClaudeCode(LoginChoice::Transfer), 1)
        .unwrap();
    assert_eq!(
        transfer.request(&client).unwrap(),
        (
            "/v1/first-run/claude-code-login".into(),
            json!({"choice":"transfer"})
        )
    );
    assert_eq!(
        setup.finish(&transfer, Err("Unable to transfer".into())),
        Completion::Updated
    );
    assert!(
        matches!(&setup.submission, Submission::Error { message,.. } if message == "Unable to transfer")
    );
    let later = setup
        .answer(setup.question().unwrap().decline(), 2)
        .unwrap();
    assert_eq!(
        later.request(&client).unwrap().1,
        json!({"choice":"notNow"})
    );
    assert_eq!(
        setup.finish(&later, Ok(status(json!({"state":"done"})))),
        Completion::Updated
    );
    setup.update(offer);
    assert!(setup.ready());
}

#[test]
fn sign_in_handoff_requires_success_even_when_status_arrives_before_the_post_result() {
    let client = local();
    let mut setup = Setup::new(&client, "Test", asking(&[]), Step::Done);
    let choice = Choice::ClaudeCode(LoginChoice::SignIn);
    let first = setup.answer(choice.clone(), 1).unwrap();
    assert_eq!(
        setup.finish(&first, Err("Offline".into())),
        Completion::Updated
    );
    let retry = setup.answer(choice, 2).unwrap();
    assert_eq!(
        retry.request(&client).unwrap().1,
        json!({"choice":"signIn"})
    );
    let done = status(json!({"state":"done"}));
    setup.update(done.clone());
    assert_eq!(setup.finish(&first, Ok(done.clone())), Completion::Stale);
    assert!(!setup.ready());
    assert_eq!(setup.finish(&retry, Ok(done.clone())), Completion::SignIn);
    assert_eq!(setup.finish(&retry, Ok(done)), Completion::Stale);
    assert!(!setup.ready());
    setup.models = Step::Skipped;
    assert!(setup.finish_sign_in(Step::Running));
    assert!(!setup.ready());
    assert_eq!(setup.models, Step::Running);
    assert!(!setup.finish_sign_in(Step::Failed));
    assert_eq!(setup.models, Step::Running);
    setup.models = Step::Done;
    assert!(setup.ready());
}

#[test]
fn import_failure_without_a_project_list_ends_a_partial_scan() {
    let scanning = status(json!({
        "state": "running", "harnesses": [], "projects": [{"id":"p", "name":"Sample"}]
    }));
    let mut setup = Setup::new(&local(), "Test", scanning, Step::Done);
    setup.advance(Duration::ZERO, true);
    setup.update(status(json!({"state":"failed","harnesses":[]})));
    setup.advance(Duration::from_secs(1), true);
    assert_eq!(setup.rows()[1].state, Some(Step::Failed));
    assert_eq!(setup.rows()[1].found[0].name, "Sample");
    assert!(!setup.ready());
    assert!(matches!(
        Screen::from(setup).default_action(),
        Some(OnboardingEvent::RefreshSetup(_))
    ));
}

#[test]
fn streamed_projects_wait_for_harnesses_and_catch_up_with_the_final_batch() {
    let ms = Duration::from_millis;
    let client = local();
    let mut setup = Setup::new(
        &client,
        "Test",
        status(json!({
            "state":"running", "harnesses":[{"name":"Agent"}],
            "projects":[{"name":"A"}, {"name":"B"}]
        })),
        Step::Done,
    );
    setup.advance(ms(0), false);
    setup.advance(ms(140), false);
    assert!(setup.rows()[1].found.is_empty());
    setup.advance(ms(280), false);
    assert_eq!(setup.rows()[1].found.len(), 1);
    assert_eq!(setup.rows()[1].found[0].name, "A");
    setup.advance(ms(420), false);
    assert_eq!(setup.rows()[1].found[1].name, "B");
    assert_eq!(setup.rows()[1].state, Some(Step::Running));

    let projects: Vec<_> = ('A'..='H').map(|name| json!({"name":name})).collect();
    setup.update(status(json!({"state":"done", "projects":projects})));
    assert_eq!(setup.advance(ms(420), false), Some(ms(800) / 6));
    setup.advance(ms(1219), false);
    assert_eq!(setup.rows()[1].found.len(), 7);
    assert_eq!(setup.rows()[2].state, None);
    setup.advance(ms(1220), false);
    assert_eq!(setup.rows()[1].found[7].name, "H");
    assert_eq!(setup.rows()[2].state, Some(Step::Done));
}

#[test]
fn a_late_question_interrupts_completion_without_erasing_discovered_names() {
    let mut setup = Setup::existing(
        &local(),
        "Test",
        vec!["Agent".into()],
        vec!["One".into()],
        Step::Done,
    );
    assert_eq!(setup.phase(), Phase::Ready);
    assert!(setup.update(asking(&["documents"])));
    assert_eq!(setup.advance(Duration::from_secs(1), false), None);
    assert!(!setup.ready());
    assert_eq!(setup.advance(Duration::from_secs(60), false), None);
    assert!(matches!(setup.question(), Some(Question::Folder(folder)) if folder.id == "documents"));
    setup.update(status(json!({"state":"done"})));
    assert_eq!(
        setup.advance(Duration::from_secs(61), false),
        Some(Duration::from_millis(400))
    );
    assert_eq!(setup.rows()[0].found[0].name, "Agent");
    assert_eq!(setup.rows()[1].found[0].name, "One");
}

#[test]
fn slow_discovery_allows_starting_without_pretending_to_be_finished() {
    let mut setup = Setup::new(
        &local(),
        "Test",
        status(json!({"state":"running"})),
        Step::Done,
    );
    setup.advance(Duration::ZERO, false);
    assert_eq!(
        setup.advance(Duration::from_millis(14_999), false),
        Some(Duration::from_millis(1))
    );
    assert_eq!(setup.phase(), Phase::Working);
    setup.advance(Duration::from_secs(15), false);
    assert!(!setup.ready());
    assert!(matches!(
        Screen::from(setup).default_action(),
        Some(OnboardingEvent::GetStarted(_))
    ));
}
