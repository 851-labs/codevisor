use super::{Host, Project, RepositoryCheckout, RepositoryHost};
use anyhow::Result;
use desktop_core::Client;
use serde_json::{Value, json};
use std::{
    future::Future,
    pin::Pin,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};

fn source() -> Value {
    json!({
        "id":"garden","name":"Garden","createdAt":"2026-01-02",
        "locations":[{"id":"root","projectId":"garden","serverId":"linux","folderPath":"/garden","isGitRepository":true}]
    })
}

fn project(record: Value) -> Project {
    serde_json::from_value(record).unwrap()
}

#[test]
fn a_git_checkout_without_a_remote_can_enter_publication() {
    let project = project(source());
    let selected = RepositoryCheckout::from_project(&project).unwrap();
    assert!(selected.verify(&project).is_ok());
    assert!(project.can_publish());
}

#[test]
fn blocked_remotes_and_non_git_folders_are_distinct_from_unpublished_checkouts() {
    let selected = RepositoryCheckout::from_project(&project(source())).unwrap();
    for remote in [
        "",
        "https://user@host/path",
        "file:///garden",
        "git@host:other",
    ] {
        let mut changed = source();
        changed["repoUrl"] = json!(remote);
        assert!(selected.verify(&project(changed)).is_err());
    }
    let mut plain = source();
    plain["locations"][0]["isGitRepository"] = json!(false);
    assert!(selected.verify(&project(plain)).is_err());
}

#[test]
fn a_new_or_moved_registration_invalidates_setup() {
    let selected = RepositoryCheckout::from_project(&project(source())).unwrap();
    for (key, replacement) in [
        ("serverId", "another"),
        ("folderPath", "/another"),
        ("id", "new"),
    ] {
        let mut changed = source();
        changed["locations"][0][key] = json!(replacement);
        assert!(selected.verify(&project(changed)).is_err());
    }
    let mut changed = source();
    changed["createdAt"] = json!("2026-01-03");
    assert!(selected.verify(&project(changed)).is_err());
}

#[test]
fn a_published_project_cannot_be_silently_repointed() {
    let mut record = source();
    record["repoUrl"] = json!("https://git.example/team/garden.git");
    record["repoKey"] = json!("git.example/team/garden");
    let selected = RepositoryCheckout::from_project(&project(record.clone())).unwrap();
    assert!(selected.verify(&project(record.clone())).is_ok());
    record["repoUrl"] = json!("git@git.example:team/garden.git");
    assert!(selected.verify(&project(record)).is_err());
}

struct Access {
    active: Arc<AtomicBool>,
    client: Client,
}

impl RepositoryHost for Access {
    fn server_id(&self) -> &str {
        "machine"
    }
    fn name(&self) -> &str {
        "Desktop"
    }
    fn client(&self) -> &Client {
        &self.client
    }
    fn available(&self) -> bool {
        self.active.load(Ordering::Acquire)
    }
    fn verify_installation(&self) -> Pin<Box<dyn Future<Output = Result<String>> + Send + '_>> {
        Box::pin(async { Ok("installation".into()) })
    }
}

#[test]
fn the_callers_grant_and_the_dialog_must_both_stay_live() {
    let active = Arc::new(AtomicBool::new(true));
    let open = || {
        Host::repository(Access {
            active: active.clone(),
            client: Client::new("https://example.invalid", None).unwrap(),
        })
    };
    let host = open().unwrap();
    let route = host.route.clone();
    assert!(route.checked().is_ok());
    assert!(
        futures_util::FutureExt::now_or_never(route.verified())
            .unwrap()
            .is_ok()
    );
    assert_eq!(route.installation(), Some("installation"));
    drop(host);
    assert!(route.checked().is_err());
    let host = open().unwrap();
    active.store(false, Ordering::Release);
    assert!(open().is_err());
    assert!(host.route.checked().is_err());
}

#[test]
fn access_checks_cannot_forward_to_another_machine_or_an_unverified_git_origin() {
    let mut checkout = RepositoryCheckout::from_project(&project(source())).unwrap();
    assert!(checkout.access_url("linux").is_err());
    checkout.remote = Some("https://git.example/team/garden".into());
    assert!(checkout.access_url("linux").is_err());
    checkout.repository = Some("git.example/team/garden".into());
    assert!(checkout.access_url("linux").is_ok());
    assert!(checkout.access_url("elsewhere").is_err());
    for other in [
        "https://git.example/team/other",
        "https://user@git.example/team/garden",
        "file:///garden",
    ] {
        checkout.remote = Some(other.into());
        assert!(checkout.access_url("linux").is_err());
    }
}
