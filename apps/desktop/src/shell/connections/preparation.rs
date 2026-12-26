use super::{Client, Machine, identify, worktree};
use crate::shell::readiness::{self, Migration, Status, git};
use desktop_onboarding::Preparation;
use std::time::{Duration, Instant};
use tokio::sync::watch;

pub(super) enum Source {
    Fixed(Client),
    Worktree(worktree::Attempt),
}

pub(super) enum Step {
    Complete(Client, Machine),
    Direct,
    Pending(Preparation),
}

impl Step {
    pub(super) fn for_client(client: Client, status: Status) -> Self {
        Self::Pending(match status {
            Status::Ready(machine) => return Self::Complete(client, machine),
            Status::Direct => return Self::Direct,
            Status::Waiting(message) => Preparation::Waiting(message),
            Status::Failed(message) => Preparation::Failed(message),
            Status::MissingGit => Preparation::MissingGit,
            Status::Migrating(Migration {
                id,
                name,
                completed,
                total,
            }) => Preparation::Migrating {
                step: id,
                name,
                completed,
                total,
            },
        })
    }
}

fn interval(progress: &Preparation) -> Option<Duration> {
    match progress {
        Preparation::WaitingForProcess
        | Preparation::Migrating { .. }
        | Preparation::Starting { .. } => Some(Duration::from_millis(500)),
        Preparation::MissingGit | Preparation::Waiting(_) => Some(Duration::from_secs(2)),
        Preparation::Failed(_) => None,
    }
}

const STALLED: Duration = Duration::from_secs(30);
const MAX_STARTUP: Duration = Duration::from_secs(600);

struct Deadline {
    started: Instant,
    changed: Instant,
    phase: Option<Preparation>,
}

impl Deadline {
    fn new(now: Instant) -> Self {
        Self {
            started: now,
            changed: now,
            phase: None,
        }
    }

    fn check(&mut self, pending: Preparation, now: Instant) -> Preparation {
        if matches!(pending, Preparation::MissingGit | Preparation::Failed(_)) {
            *self = Self::new(now);
            return pending;
        }
        let progress = !matches!(
            (&self.phase, &pending),
            (Some(Preparation::Waiting(_)), Preparation::Waiting(_))
        ) && self.phase.as_ref() != Some(&pending);
        if progress {
            self.changed = now;
            self.phase = Some(pending.clone());
        }
        if now.duration_since(self.started) >= MAX_STARTUP
            || now.duration_since(self.changed) >= STALLED
        {
            return Preparation::Failed(match pending {
                Preparation::WaitingForProcess => "No development server started in this worktree. Start it with bun run dev, then try again.".into(),
                _ => "Codevisor Server stopped making progress. Check the development server log, then try again or choose another server.".into(),
            });
        }
        pending
    }
}

pub(super) async fn prepare(
    mut source: Source,
    device: Option<String>,
    messages: watch::Sender<Option<Preparation>>,
    mut wake: watch::Receiver<()>,
) -> anyhow::Result<(Client, Machine)> {
    if let Source::Fixed(client) = &source
        && (device.is_some() || client.development_boot().is_none())
    {
        let (client, machine) = identify(client.clone(), device.as_deref()).await?;
        if readiness::local_installation(&client, &machine)
            && git::missing(git::health(&client).await)
        {
            messages
                .send(Some(Preparation::MissingGit))
                .map_err(|_| anyhow::anyhow!("Connection cancelled."))?;
            git::wait(&client).await?;
            return identify(client, None).await;
        }
        return Ok((client, machine));
    }
    let mut deadline = Deadline::new(Instant::now());
    loop {
        let step = match &mut source {
            Source::Fixed(client) => {
                Step::for_client(client.clone(), readiness::probe(client).await)
            }
            Source::Worktree(attempt) => attempt.check().await,
        };
        let phase = match step {
            Step::Complete(client, machine) => return Ok((client, machine)),
            Step::Direct => anyhow::bail!("Couldn’t verify the worktree server."),
            Step::Pending(phase) => deadline.check(phase, Instant::now()),
        };
        let delay = interval(&phase);
        if delay.is_none() {
            wake.borrow_and_update();
        }
        if messages.borrow().as_ref() != Some(&phase) {
            messages
                .send(Some(phase))
                .map_err(|_| anyhow::anyhow!("Connection cancelled."))?;
        }
        if let Some(delay) = delay {
            if let Ok(result) = tokio::time::timeout(delay, wake.changed()).await {
                result?;
            }
        } else {
            wake.changed().await?;
            deadline = Deadline::new(Instant::now());
            if let Source::Worktree(attempt) = &mut source {
                attempt.retry();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn machine(platform: &str) -> Machine {
        serde_json::from_value(serde_json::json!({
            "id":"local", "machineId":"install", "platform":platform, "version":"1", "name":"Desktop"
        })).unwrap()
    }

    #[tokio::test]
    async fn local_git_check_includes_returning_loopback_installs_only_on_the_host_platform() {
        let platform = if cfg!(target_os = "macos") {
            "darwin"
        } else if cfg!(target_os = "windows") {
            "win32"
        } else {
            "linux"
        };
        let server = machine(platform);
        let client = Client::new("http://127.0.0.1:4001", None).unwrap();
        assert!(!readiness::local_installation(&client, &server));
        client.bind_local(&server).unwrap();
        assert!(readiness::local_installation(&client, &server));
        assert!(!readiness::local_installation(
            &client,
            &machine("unrelated")
        ));
        let mut other = server.clone();
        other.id = "different".into();
        assert!(!readiness::local_installation(&client, &other));
        other.id.clone_from(&server.id);
        other.machine_id = Some("replacement".into());
        assert!(!readiness::local_installation(&client, &other));
        let relay = Client::remote("http://127.0.0.1:4001", "test".into()).unwrap();
        assert!(!readiness::local_installation(&relay, &server));
        let remote = Client::new("https://example.invalid", None).unwrap();
        assert!(!readiness::local_installation(&remote, &server));
    }

    #[test]
    fn a_missing_server_shows_startup_instructions_after_timeout() {
        let start = Instant::now();
        let mut deadline = Deadline::new(start);
        assert_eq!(
            deadline.check(Preparation::WaitingForProcess, start),
            Preparation::WaitingForProcess
        );
        let value = deadline.check(Preparation::WaitingForProcess, start + STALLED);
        assert!(matches!(value, Preparation::Failed(reason) if reason.contains("bun run dev")));
    }

    #[test]
    fn changing_transport_errors_and_repeated_checks_cannot_extend_the_wait_forever() {
        let start = Instant::now();
        let mut deadline = Deadline::new(start);
        for (second, message) in [(0, "refused"), (15, "timeout"), (29, "refused")] {
            let phase = Preparation::Waiting(message.into());
            assert_eq!(
                deadline.check(phase.clone(), start + Duration::from_secs(second)),
                phase
            );
        }
        let failed = deadline.check(Preparation::Waiting("timeout".into()), start + STALLED);
        assert!(matches!(failed, Preparation::Failed(_)));
        assert!(interval(&failed).is_none());
    }

    #[test]
    fn real_database_progress_extends_the_idle_limit_with_a_hard_stop_and_fresh_retry() {
        let start = Instant::now();
        let mut deadline = Deadline::new(start);
        for i in 0..=30 {
            let work = Preparation::Starting {
                stage: "Preparing database",
                completed: 3,
                total: 7,
                work: Some((i, 100)),
            };
            let now = start + Duration::from_secs(i * 20);
            let value = deadline.check(work.clone(), now);
            if i < 30 {
                assert_eq!(value, work);
            } else {
                assert!(matches!(value, Preparation::Failed(_)));
                assert_eq!(Deadline::new(now).check(work.clone(), now), work);
            }
        }
    }

    #[test]
    fn installing_git_is_a_user_action_and_stays_available() {
        let start = Instant::now();
        let mut deadline = Deadline::new(start);
        assert_eq!(
            deadline.check(Preparation::MissingGit, start + MAX_STARTUP),
            Preparation::MissingGit
        );
    }

    #[test]
    fn migration_shows_the_reported_step_and_keeps_polling_while_failures_wait_for_retry() {
        let client = Client::new("https://server.example", None).unwrap();
        let Step::Pending(progress) = Step::for_client(
            client.clone(),
            Status::Migrating(Migration {
                id: "database".into(),
                name: "Copying data".into(),
                completed: 9,
                total: 20,
            }),
        ) else {
            panic!("expected update view")
        };
        assert_eq!(
            progress,
            Preparation::Migrating {
                step: "database".into(),
                name: "Copying data".into(),
                completed: 9,
                total: 20
            }
        );
        assert!(interval(&progress).is_some());
        assert!(interval(&Preparation::Waiting("Starting".into())).is_some());
        assert!(interval(&Preparation::MissingGit).is_some());
        assert!(interval(&Preparation::Failed("Failed".into())).is_none());
        assert!(matches!(
            Step::for_client(client, Status::Direct),
            Step::Direct
        ));
    }
}
