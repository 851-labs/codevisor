mod settings;

use super::{
    Detail, Echoes, Goal, HistoryPage, Message, Plan, Queued, Request, StateUpdate, Summary,
};
use crate::{
    action::{Action, Delivery, Effect, Prompt, SessionApi},
    submission::validate_runner_message,
};
use anyhow::{Context, Result, ensure};
use desktop_core::{
    Client,
    navigation::{Project, Session},
    segment,
};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tokio::sync::OnceCell;
use uuid::Uuid;

#[derive(Clone, Default)]
pub(crate) struct Runner {
    request: Arc<OnceCell<OpenRequest>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OpenRequest {
    session: ExistingSession,
    transcript_limit: u64,
    #[serde(skip)]
    directory: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ExistingSession {
    id: String,
    project_id: String,
    harness_id: &'static str,
}

#[derive(Deserialize)]
struct Opened {
    session: Summary,
    transcript: Transcript,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Transcript {
    #[serde(flatten)]
    page: Page,
    pending_question: Option<Request>,
    #[serde(default)]
    pending_plan_approval: bool,
    goal: Option<Goal>,
    session_plan: Option<Plan>,
    #[serde(default)]
    state_updates: Vec<StateUpdate>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Page {
    event_cursor: u64,
    items: Vec<Message>,
    next_before: Option<String>,
    has_more: bool,
    has_newer: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RunnerPrompt<'a> {
    message_id: &'a str,
    client_action_id: Uuid,
    text: &'a str,
    delivery: Delivery,
}

pub async fn reopen_runner_chat(client: &Client, project: &str, id: &str) -> Result<Session> {
    #[derive(Deserialize)]
    struct Reopened {
        session: Session,
    }

    let device = client
        .runner_device()
        .context("This isn’t a verified runner.")?;
    let projects: Vec<Project> = client.get("/v1/projects").await?;
    let mut request = OpenRequest::existing(&projects, id, device)?;
    ensure!(
        request.session.project_id == project,
        "The sandbox checkout changed."
    );
    request.transcript_limit = 1;
    client.verify_runner().await?;
    let Reopened { session } = client
        .post(&format!("/v1/sessions/{}/open", segment(id)), &request)
        .await?;
    ensure!(
        session.id == id
            && session.project_id == project
            && session.server_id.as_deref() == Some(device)
            && session.cwd.as_deref() == Some(request.directory.as_str())
            && session.harness_id == request.session.harness_id
            && !session.is_archived,
        "The runner opened a different chat."
    );
    Ok(session)
}

impl Runner {
    pub async fn detail(&self, api: &SessionApi) -> Result<Detail> {
        let device = api
            .client
            .runner_device()
            .filter(|id| !id.trim().is_empty())
            .context("Couldn’t verify this runner.")?;
        let request = self
            .request
            .get_or_try_init(|| async {
                let projects: Vec<Project> = api.client.get("/v1/projects").await?;
                OpenRequest::existing(&projects, &api.session, device)
            })
            .await?;
        api.client.verify_runner().await?;
        let opened = api
            .client
            .post(&format!("{}/open", api.path), request)
            .await?;
        let detail = request.detail(opened, device)?;
        Ok(detail.with_runner_queue(api.visible_queue().await?))
    }

    pub fn valid_message_id(id: &str) -> bool {
        !id.is_empty() && id.encode_utf16().count() <= 200
    }

    pub fn prompt(prompt: &Prompt) -> Result<impl Serialize + '_> {
        ensure!(
            !prompt.delivery.is_bot(),
            "Runner chats don’t support bots."
        );
        ensure!(
            Self::valid_message_id(&prompt.message_id),
            "Invalid message ID for this runner."
        );
        validate_runner_message(&prompt.text, !prompt.attachments.is_empty())
            .map_err(anyhow::Error::msg)?;
        Ok(RunnerPrompt {
            message_id: &prompt.message_id,
            client_action_id: prompt.client_action_id,
            text: &prompt.text,
            delivery: Delivery::Queue,
        })
    }

    pub fn answer(id: String, result: serde_json::Value) -> Result<Effect> {
        ensure!(
            result["queued"].as_bool() == Some(true),
            "The runner didn’t queue this answer."
        );
        Ok(Effect::AnswerQueued(id))
    }

    pub fn action(action: Action) -> Result<Action> {
        match action {
            action if Self::allows_setting(&action) => Ok(action),
            Action::Stop | Action::Remove(_) | Action::Reorder(_) | Action::SendNow(_) => {
                Ok(action)
            }
            Action::Answer { id, answers, .. } => Ok(Action::Answer {
                id,
                answers,
                exit: None,
            }),
            Action::Update {
                ref text,
                ref attachments,
                ..
            } => {
                validate_runner_message(text, !attachments.is_empty())
                    .map_err(anyhow::Error::msg)?;
                Ok(action)
            }
            _ => anyhow::bail!("This action isn’t available on this runner."),
        }
    }
}

impl OpenRequest {
    fn existing(projects: &[Project], id: &str, device: &str) -> Result<Self> {
        let project = Project::runner_checkout(projects, device)?;
        ensure!(
            Uuid::parse_str(id).is_ok_and(|uuid| !uuid.is_nil()),
            "Invalid chat ID for this runner."
        );
        Ok(Self {
            session: ExistingSession {
                id: id.into(),
                project_id: project.id.clone(),
                harness_id: "codex",
            },
            transcript_limit: 64,
            directory: project.locations[0].folder_path.clone(),
        })
    }

    fn detail(&self, opened: Opened, device: &str) -> Result<Detail> {
        let Opened {
            session,
            transcript,
        } = opened;
        ensure!(
            session.id == self.session.id
                && session.server_id == device
                && session.cwd == self.directory
                && session
                    .project_id
                    .eq_ignore_ascii_case(&self.session.project_id)
                && session.harness_id == self.session.harness_id,
            "The runner opened a different chat."
        );
        let event_cursor = transcript.page.event_cursor;
        let page = transcript.page.history(&session.id, None)?;
        Ok(Detail {
            session,
            runner: true,
            read: None,
            prompt_queue: Vec::new(),
            event_cursor,
            next_before: page.next_before,
            pending_question: transcript.pending_question,
            pending_plan_approval: transcript.pending_plan_approval,
            goal: transcript.goal,
            session_plan: transcript.session_plan,
            update_gate: None,
            auto_resume: None,
            skills: None,
            state_updates: transcript.state_updates,
            conversation: Vec::new(),
            items: page.items,
            earlier_echoes: Echoes::default(),
        })
    }
}

impl Detail {
    fn with_runner_queue(mut self, mut queue: Vec<Queued>) -> Self {
        queue.retain(|item| !self.echoed(&item.id, item.attribution.as_ref()));
        self.prompt_queue = queue;
        self
    }
}

impl Page {
    pub(super) fn earlier(self, id: &str, before: u64, cursor: &mut u64) -> Result<HistoryPage> {
        ensure!(
            self.event_cursor >= *cursor,
            "The runner’s history changed while checking delivery."
        );
        *cursor = self.event_cursor;
        self.history(id, Some(before))
    }

    fn history(self, id: &str, before: Option<u64>) -> Result<HistoryPage> {
        ensure!(
            self.items
                .iter()
                .all(|item| item.session_id.as_deref() == Some(id)
                    && item
                        .sequence
                        .is_some_and(|seq| before.is_none_or(|limit| seq < limit))),
            "Transcript does not belong to this chat."
        );
        let next = self
            .next_before
            .as_deref()
            .map(str::parse::<u64>)
            .transpose()?;
        ensure!(
            self.has_newer == before.is_some()
                && self.has_more == next.is_some()
                && self
                    .items
                    .windows(2)
                    .all(|pair| pair[0].sequence < pair[1].sequence)
                && next
                    .is_none_or(|n| self.items.first().and_then(|item| item.sequence) == Some(n)),
            "Couldn’t verify this chat’s history."
        );
        Ok(HistoryPage {
            items: self.items,
            next_before: self.next_before,
        })
    }
}

#[cfg(test)]
mod tests;
