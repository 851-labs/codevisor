use super::{Client, Machine, identify};
use crate::shell::readiness::{self, Migration, Status};
use desktop_onboarding::Preparation;
use std::{sync::Arc, time::Duration};
use tokio::sync::{Notify, watch};

enum Step {
    Complete(Machine),
    Direct,
    Pending(Preparation),
}

impl From<Status> for Step {
    fn from(status: Status) -> Self {
        Self::Pending(match status {
            Status::Ready(machine) => return Self::Complete(machine),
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
        Preparation::Migrating { .. } => Some(Duration::from_millis(500)),
        Preparation::MissingGit | Preparation::Waiting(_) => Some(Duration::from_secs(2)),
        Preparation::Failed(_) => None,
    }
}

pub(super) async fn prepare(
    client: Client,
    device: Option<String>,
    messages: watch::Sender<Option<Preparation>>,
    wake: Arc<Notify>,
) -> anyhow::Result<(Client, Machine)> {
    if device.is_some() {
        return identify(client, device.as_deref()).await;
    }
    loop {
        let step = Step::from(readiness::probe(&client).await);
        let pending = match step {
            Step::Complete(machine) => return Ok((client, machine)),
            Step::Direct => return identify(client, None).await,
            Step::Pending(phase) => phase,
        };
        let delay = interval(&pending);
        if messages.borrow().as_ref() != Some(&pending) {
            messages
                .send(Some(pending))
                .map_err(|_| anyhow::anyhow!("Connection cancelled."))?;
        }
        if let Some(delay) = delay {
            let _ = tokio::time::timeout(delay, wake.notified()).await;
        } else {
            wake.notified().await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migration_shows_the_reported_step_and_keeps_polling_while_failures_wait_for_retry() {
        let Step::Pending(progress) = Step::from(Status::Migrating(Migration {
            id: "database".into(),
            name: "Copying data".into(),
            completed: 9,
            total: 20,
        })) else {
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
        assert!(matches!(Step::from(Status::Direct), Step::Direct));
    }
}
