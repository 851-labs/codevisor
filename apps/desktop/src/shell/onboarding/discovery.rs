use crate::shell::readiness::git;
use desktop_core::{Client, navigation::Project};
use desktop_onboarding::{FirstRunStatus, Setup, Step};
use serde::Deserialize;
use serde_json::Value;
use std::time::Duration;
use tokio::time::{sleep, timeout};

const LOOKUP_TIMEOUT: Duration = Duration::from_secs(3);
const DISCOVERY_WINDOW: Duration = Duration::from_secs(15);
const DISCOVERY_RETRY: Duration = Duration::from_millis(500);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Check {
    Automatic,
    Questions,
    Requested,
    Poll,
    AfterGit,
}

impl Check {
    async fn lookup<Read, Pause>(
        self,
        mut read: impl FnMut() -> Read,
        mut pause: impl FnMut(Duration) -> Pause,
    ) -> anyhow::Result<FirstRunStatus>
    where
        Read: Future<Output = anyhow::Result<FirstRunStatus>>,
        Pause: Future<Output = ()>,
    {
        if !matches!(self, Self::Automatic | Self::Questions) {
            return read().await;
        }
        timeout(DISCOVERY_WINDOW, async {
            loop {
                let answer = timeout(LOOKUP_TIMEOUT, read())
                    .await
                    .unwrap_or_else(|error| Err(error.into()));
                if !answer
                    .as_ref()
                    .is_err_and(crate::shell::readiness::transient_read)
                {
                    return answer;
                }
                pause(DISCOVERY_RETRY).await;
            }
        })
        .await?
    }
}

pub(super) enum Discovery {
    First(FirstRunStatus),
    MissingGit(FirstRunStatus),
    Existing(Vec<String>, Vec<String>),
}

#[derive(Deserialize)]
struct Harness {
    name: String,
    readiness: Readiness,
}

#[derive(Deserialize)]
struct Readiness {
    state: String,
}

impl Discovery {
    fn checks_local_setup(client: &Client, local_installation: bool) -> bool {
        local_installation && !client.is_remote()
    }

    pub async fn load(
        client: &Client,
        check: Check,
        local_installation: bool,
    ) -> anyhow::Result<Option<Self>> {
        if Self::checks_local_setup(client, local_installation) {
            match check.lookup(|| FirstRunStatus::load(client), sleep).await {
                Ok(status)
                    if check != Check::Requested
                        || status.is_new_install()
                        || status.has_questions() =>
                {
                    return Ok(Some(Self::first(status, check, git::health(client)).await));
                }
                Err(error) if matches!(check, Check::Poll | Check::AfterGit) => return Err(error),
                _ => {}
            }
        }
        if check != Check::Requested {
            return Ok(None);
        }
        let (harnesses, projects) = tokio::try_join!(
            client.get::<Vec<Harness>>("/v1/harnesses"),
            client.get::<Vec<Project>>("/v1/projects"),
        )?;
        Ok(Some(Self::existing(harnesses, projects)))
    }

    async fn first(
        status: FirstRunStatus,
        check: Check,
        health: impl Future<Output = anyhow::Result<Value>>,
    ) -> Self {
        let starting_setup =
            matches!(check, Check::Automatic | Check::Requested) && status.is_new_install();
        if starting_setup && git::missing(health.await) {
            return Self::MissingGit(status);
        }
        Self::First(status)
    }

    fn existing(harnesses: Vec<Harness>, projects: Vec<Project>) -> Self {
        let installed = harnesses
            .into_iter()
            .filter(|h| h.readiness.state == "ready")
            .map(|h| h.name)
            .collect();
        let visible = projects
            .into_iter()
            .filter(|p| !p.is_bot && !p.is_scratch)
            .map(|p| p.name)
            .collect();
        Self::Existing(installed, visible)
    }

    pub fn follow(status: &FirstRunStatus) -> bool {
        status.is_running() || status.has_questions()
    }

    pub fn next_check(&self) -> Option<Check> {
        match self {
            Self::MissingGit(_) => Some(Check::AfterGit),
            Self::First(status) if Self::follow(status) => Some(Check::Poll),
            _ => None,
        }
    }

    pub fn setup(self, client: &Client, title: String, state: Step) -> Setup {
        match self {
            Self::First(status) => Setup::new(client, title, status, state),
            Self::MissingGit(status) => Setup::waiting_for_git(client, title, status, state),
            Self::Existing(harnesses, projects) => {
                Setup::existing(client, title, harnesses, projects, state)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::future::ready;

    #[tokio::test]
    async fn setup_discovery_recovers_without_another_navigation_event() {
        for check in [Check::Automatic, Check::Questions] {
            let mut calls = 0;
            let mut waits = vec![];
            let result = check
                .lookup(
                    || {
                        calls += 1;
                        ready(match calls {
                            1 => {
                                Err(std::io::Error::from(std::io::ErrorKind::ConnectionReset)
                                    .into())
                            }
                            2 => Err(desktop_core::ServerError {
                                status: "503".parse().unwrap(),
                                message: String::new(),
                            }
                            .into()),
                            _ => Ok(serde_json::from_value(json!({"state":"running"})).unwrap()),
                        })
                    },
                    |delay| {
                        waits.push(delay);
                        ready(())
                    },
                )
                .await;
            assert!(result.unwrap().is_running());
            assert_eq!(calls, 3);
            assert_eq!(waits, [Duration::from_millis(500); 2]);
        }
    }

    #[tokio::test]
    async fn setup_discovery_drops_the_pending_retry_when_the_guide_is_closed() {
        use futures_util::FutureExt;
        let mut calls = 0;
        let mut pauses = 0;
        let pending = Check::Automatic.lookup(
            || {
                calls += 1;
                ready(Err(std::io::Error::from(
                    std::io::ErrorKind::ConnectionReset,
                )
                .into()))
            },
            |_| {
                pauses += 1;
                std::future::pending()
            },
        );
        assert!(pending.now_or_never().is_none());
        assert_eq!((calls, pauses), (1, 1));
    }

    #[tokio::test]
    async fn setup_discovery_preserves_explicit_checks_and_rejects_permanent_failures() {
        for (check, code) in [
            (Check::Requested, "503"),
            (Check::AfterGit, "503"),
            (Check::Poll, "503"),
            (Check::Automatic, "401"),
            (Check::Questions, "403"),
            (Check::Automatic, "404"),
        ] {
            let result = check
                .lookup(
                    || async {
                        Err(desktop_core::ServerError {
                            status: code.parse().unwrap(),
                            message: String::new(),
                        }
                        .into())
                    },
                    |_| async { panic!("unexpected retry") },
                )
                .await;
            assert!(result.is_err_and(|error| error.is::<desktop_core::ServerError>()));
        }
    }

    #[tokio::test]
    async fn a_forwarded_loopback_server_cannot_offer_local_folder_or_login_questions() {
        let client = Client::new("http://127.0.0.1:4200", None).unwrap();
        let remote = Client::remote("http://127.0.0.1:4200", "test".into()).unwrap();
        assert!(!Discovery::checks_local_setup(&client, false));
        assert!(Discovery::checks_local_setup(&client, true));
        assert!(!Discovery::checks_local_setup(&remote, true));
    }

    #[tokio::test]
    async fn no_automatic_setup_or_followup_queries_on_remote_connections() {
        for client in [
            Client::new("https://example.invalid", None).unwrap(),
            Client::remote("http://127.0.0.1:1", "test".into()).unwrap(),
        ] {
            for check in [
                Check::Automatic,
                Check::Poll,
                Check::Questions,
                Check::AfterGit,
            ] {
                assert!(
                    Discovery::load(&client, check, false)
                        .await
                        .unwrap()
                        .is_none()
                );
            }
        }
    }

    #[tokio::test]
    async fn only_explicit_missing_defers_first_run_until_the_git_recheck() {
        let status: FirstRunStatus =
            serde_json::from_value(json!({"state":"done","harnesses":[]})).unwrap();
        for (payload, next) in [
            (json!({"git":"missing"}), Some(Check::AfterGit)),
            (json!({"git":"ready"}), None),
            (json!({"ok":true}), None),
            (json!({"git":null}), None),
            (json!({"git":"unknown"}), None),
            (json!({"git":false}), None),
            (json!(["missing"]), None),
        ] {
            let health = async { Ok(payload) };
            let found = Discovery::first(status.clone(), Check::Requested, health).await;
            assert_eq!(found.next_check(), next);
        }
        let running: FirstRunStatus = serde_json::from_value(json!({"state":"running"})).unwrap();
        let missing = async { Ok(json!({"git":"missing"})) };
        let found = Discovery::first(running.clone(), Check::Automatic, missing).await;
        assert_eq!(found.next_check(), Some(Check::AfterGit));
        let unavailable = async { anyhow::bail!("Health unavailable") };
        let found = Discovery::first(running, Check::Automatic, unavailable).await;
        assert_eq!(found.next_check(), Some(Check::Poll));
    }

    #[tokio::test]
    async fn existing_machines_questions_and_status_refreshes_skip_health() {
        for (check, payload, next) in [
            (Check::Automatic, json!({"state":"notApplicable"}), None),
            (Check::Automatic, json!({"state":"done"}), None),
            (
                Check::Requested,
                json!({"state":"done","claudeCodeLogin":{}}),
                Some(Check::Poll),
            ),
            (
                Check::Questions,
                json!({"state":"running"}),
                Some(Check::Poll),
            ),
            (Check::Poll, json!({"state":"running"}), Some(Check::Poll)),
            (
                Check::AfterGit,
                json!({"state":"running"}),
                Some(Check::Poll),
            ),
        ] {
            let status = serde_json::from_value(payload).unwrap();
            let found =
                Discovery::first(status, check, async { panic!("unexpected health request") })
                    .await;
            assert_eq!(found.next_check(), next);
        }
    }

    #[test]
    fn status_polling_stops_when_finished_and_checks_for_late_questions() {
        for (value, active) in [
            (json!({"state": "done"}), false),
            (json!({"state": "done", "harnesses":[]}), false),
            (json!({"state": "failed"}), false),
            (json!({"state": "notApplicable"}), false),
            (json!({"state": "running"}), true),
            (json!({"state": "done","claudeCodeLogin":{}}), true),
            (
                json!({"state": "done","folders":[{"id":"repo","name":"Projects","path":"/test","projects":[]}]}),
                true,
            ),
        ] {
            let status = serde_json::from_value(value).unwrap();
            assert_eq!(Discovery::follow(&status), active);
        }
    }

    #[test]
    fn existing_machines_list_installed_harnesses_and_user_projects() {
        let harnesses = serde_json::from_value(json!([
            {"name":"Installed", "readiness":{"state":"ready"},"enabled":false},
            {"name":"Missing", "readiness":{"state":"unavailable"}}
        ]))
        .unwrap();
        let projects = serde_json::from_value(json!([
            {"id":"one", "name":"Repository","locations":[]},
            {"id":"two", "name":"Scratch","locations":[], "isScratch":true},
            {"id":"three", "name":"Bot","locations":[], "isBot":true}
        ]))
        .unwrap();
        let Discovery::Existing(harnesses, projects) = Discovery::existing(harnesses, projects)
        else {
            panic!()
        };
        assert_eq!(harnesses, ["Installed"]);
        assert_eq!(projects, ["Repository"]);
    }
}
