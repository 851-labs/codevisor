use super::*;
use desktop_core::Client;
use desktop_projects::{ProjectDirectory, Selection};
use serde_json::json;

fn connection() -> ConnectionId {
    Client::new("https://machine.example.test", None)
        .unwrap()
        .connection_id()
}

#[test]
fn only_resolved_git_checkouts_can_request_sandbox_git_sign_in() {
    let project = Selection {
        id: "checkout".into(),
        name: "Project".into(),
        new_worktree: false,
    };
    assert_eq!(checkout(&Target::Scratch), None);
    assert_eq!(checkout(&Target::Pending(project.clone())), None);
    let folder = |is_git| {
        Target::Project(
            project.clone(),
            ProjectDirectory {
                path: "/project".into(),
                is_git,
            },
        )
    };
    assert_eq!(checkout(&folder(false)), None);
    assert_eq!(checkout(&folder(true)), Some("checkout"));
}

#[test]
fn a_sign_in_decision_is_bound_to_the_exact_pair_of_connections_and_profile() {
    let initial = Binding {
        account: "account".into(),
        project: "source".into(),
        composer: connection(),
        host: connection(),
        profile: serde_json::from_value(
            json!({"profile":"p","account":"provider-account","host":"a","provider":"tart"}),
        )
        .unwrap(),
    };
    for other in [
        Binding {
            host: connection(),
            ..initial.clone()
        },
        Binding {
            composer: connection(),
            ..initial.clone()
        },
        Binding {
            account: "different".into(),
            ..initial.clone()
        },
        Binding {
            project: "different".into(),
            ..initial.clone()
        },
        Binding {
            profile: Choice {
                account: Some("replacement".into()),
                ..initial.profile.clone()
            },
            ..initial.clone()
        },
        Binding {
            profile: Choice {
                host: Some("b".into()),
                ..initial.profile.clone()
            },
            ..initial.clone()
        },
    ] {
        assert!(other != initial);
    }
}
