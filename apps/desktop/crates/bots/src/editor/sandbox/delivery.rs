use super::{BotSandboxRequest, BotSandboxReservation, Editor, Result, Route, Target, agent};
use crate::{
    conversation::{Bot, verify_bots},
    editor::Request,
    mascot::Mascot,
    models::{Capability, Catalog},
};
use anyhow::{Context as _, ensure};
use desktop_core::{Client, ServerError};
use gpui::App;
use std::sync::Arc;
use tokio::sync::watch;
use uuid::Uuid;

pub(super) type Reservation = Arc<dyn BotSandboxReservation>;

pub(super) struct Plan {
    source: Route,
    composer: Route,
    request: BotSandboxRequest,
    target: Target,
    id: Uuid,
    mascot: Mascot,
    model: Capability,
    move_agents: bool,
}

pub(super) struct Prepared {
    composer: Route,
    client: Client,
    request: Request,
    pub guest: Guest,
}

#[derive(Clone)]
pub(in crate::editor) struct Guest {
    pub route: Route,
    device: String,
    bot_id: String,
    harness: String,
}

pub(super) enum Outcome {
    Created(Bot),
    Rejected(anyhow::Error),
    Recovered(Bot),
    Unknown,
}

impl Plan {
    pub(super) fn status(&self) -> String {
        format!(
            "Starting a new {} for this bot…",
            self.request.profile.machine_noun
        )
    }

    pub(super) fn new(editor: &Editor, cx: &App) -> Result<Self> {
        let composer = editor.composer()?;
        let profile = editor
            .profiles
            .selected
            .clone()
            .context("Choose a sandbox profile.")?;
        ensure!(
            editor.profiles.can_save(),
            "Check sandbox availability first."
        );
        let model = editor
            .catalog
            .as_ref()
            .and_then(Catalog::selected)
            .context("Choose a model.")?
            .clone();
        let project_name = editor.name.read(cx).value().trim().to_owned();
        ensure!(!project_name.is_empty(), "A bot needs a name.");
        let request = BotSandboxRequest {
            composer: composer.client().clone(),
            profile,
            sandbox_id: Uuid::new_v4().to_string(),
            project_id: Uuid::new_v4().to_string(),
            project_name,
            harness_id: model.harness.id.clone(),
        };
        Ok(Self {
            source: editor
                .machine
                .clone()
                .context("Connect to a machine first.")?,
            composer,
            request,
            target: editor.target.clone(),
            id: editor.id,
            mascot: editor.mascot.clone().context("Choose a mascot.")?,
            model,
            move_agents: editor.move_agents,
        })
    }

    pub(super) fn reserve(&self, editor: &Editor) -> Result<Reservation> {
        let bridge = editor
            .config
            .sandboxes
            .as_ref()
            .context("Sandboxes aren’t available.")?;
        bridge.reserve(self.request.clone())
    }

    async fn start(&self, reservation: Reservation) -> Result<Guest> {
        self.composer.verified().await?;
        if let Target::Fork(bot) = &self.target {
            crate::projects::verify_fork(&self.source, bot).await?;
        }
        self.composer.check()?;
        let guest = reservation.start().await?;
        let device = guest.device_id.clone();
        let route = self.source.sandbox(guest, &self.request.sandbox_id).await?;
        Ok(Guest {
            route,
            device,
            bot_id: self.id.to_string(),
            harness: self.request.harness_id.clone(),
        })
    }

    pub(super) async fn prepare(
        self,
        reservation: Reservation,
        status: watch::Sender<String>,
    ) -> Result<Prepared> {
        let guest = self.start(reservation).await?;
        status.send_replace(format!(
            "Checking the selected agent on {}…",
            self.request.profile.name
        ));
        agent::wait(&guest.route, &guest.device, &self.model, &status).await?;
        status.send_replace("Verifying the destination…".into());
        self.composer.verified().await?;
        let (client, to) = if let Target::Fork(bot) = &self.target {
            crate::projects::verify_fork(&self.source, bot).await?;
            self.source.verify_sandbox_fork(guest.route.id()).await?;
            (self.source.client().clone(), Some(guest.route.id()))
        } else {
            (guest.route.client().clone(), None)
        };
        let request = self.target.request(
            self.id,
            &self.request.project_name,
            &self.mascot,
            Some(&self.model),
            self.move_agents,
            to,
        )?;
        Ok(Prepared {
            composer: self.composer,
            client,
            request,
            guest,
        })
    }
}

impl Prepared {
    pub(super) async fn send(self) -> Outcome {
        if let Err(error) = self
            .guest
            .route
            .verify_guest(&self.guest.device)
            .await
            .and_then(|_| self.composer.check())
        {
            return Outcome::Rejected(error);
        }
        let response = self.request.send(&self.client).await;
        Outcome::reconcile(response, self.guest.find().await)
    }
}

impl Outcome {
    fn reconcile(response: Result<Bot>, observed: Result<Option<Bot>>) -> Self {
        match (response, observed) {
            (Ok(reply), Ok(Some(bot))) if bot.require_current(&reply).is_ok() => Self::Created(bot),
            (_, Ok(Some(bot))) => Self::Recovered(bot),
            (Err(error), Ok(None)) if rejected(&error) => Self::Rejected(error),
            _ => Self::Unknown,
        }
    }
}

fn rejected(error: &anyhow::Error) -> bool {
    error
        .downcast_ref::<ServerError>()
        .is_some_and(|error| matches!(error.status.as_u16(), 400 | 403 | 404 | 422))
}

impl Guest {
    pub(super) async fn find(&self) -> Result<Option<Bot>> {
        self.route.verify_guest(&self.device).await?;
        let bots = self.route.client().get::<Vec<Bot>>("/v1/bots").await?;
        self.route.verify_guest(&self.device).await?;
        find_bot(bots, self.route.id(), &self.bot_id, &self.harness)
    }
}

fn find_bot(bots: Vec<Bot>, machine: &str, id: &str, harness: &str) -> Result<Option<Bot>> {
    verify_bots(machine, &bots)?;
    if bots.is_empty() {
        return Ok(None);
    }
    let bot = bots
        .into_iter()
        .find(|bot| bot.id == id && bot.harness_id == harness && !bot.is_archived)
        .context("Couldn’t verify the new bot on this sandbox.")?;
    Ok(Some(bot))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn bot() -> Bot {
        serde_json::from_value(json!({
            "id":"new","name":"Bot","serverId":"guest","sessionId":"chat",
            "workspaceId":"workspace","harnessId":"cli","createdAt":"2026-01-01"
        }))
        .unwrap()
    }

    #[test]
    fn recovery_requires_a_unique_live_bot_with_the_expected_identity() {
        let find = |bots| find_bot(bots, "guest", "new", "cli");
        assert!(find(vec![]).unwrap().is_none());
        assert_eq!(
            find(vec![bot()]).unwrap().unwrap().workspace_id,
            "workspace"
        );
        assert!(find(vec![bot(), bot()]).is_err());
        for other in [
            Bot {
                server_id: "source".into(),
                ..bot()
            },
            Bot {
                id: "other".into(),
                ..bot()
            },
            Bot {
                harness_id: "other".into(),
                ..bot()
            },
            Bot {
                is_archived: true,
                ..bot()
            },
            Bot {
                workspace_id: "".into(),
                ..bot()
            },
        ] {
            assert!(find(vec![other]).is_err());
        }
    }

    #[test]
    fn only_a_rejection_and_verified_empty_guest_allow_cleanup_after_post() {
        let rejected = || {
            Err(ServerError {
                status: reqwest::StatusCode::UNPROCESSABLE_ENTITY,
                message: "Invalid project".into(),
            }
            .into())
        };
        let lost = || anyhow::anyhow!("Response lost");
        assert!(matches!(
            Outcome::reconcile(rejected(), Ok(None)),
            Outcome::Rejected(_)
        ));
        assert!(matches!(
            Outcome::reconcile(rejected(), Err(lost())),
            Outcome::Unknown
        ));
        assert!(matches!(
            Outcome::reconcile(Err(lost()), Ok(None)),
            Outcome::Unknown
        ));
        assert!(matches!(
            Outcome::reconcile(Ok(bot()), Err(lost())),
            Outcome::Unknown
        ));
        assert!(matches!(
            Outcome::reconcile(Err(lost()), Ok(Some(bot()))),
            Outcome::Recovered(_)
        ));
        assert!(matches!(
            Outcome::reconcile(Ok(bot()), Ok(Some(bot()))),
            Outcome::Created(_)
        ));
    }
}
