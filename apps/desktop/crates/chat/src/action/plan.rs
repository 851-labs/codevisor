use super::{Delivery, Pick, Prompt, Receipt, SessionApi};
use crate::session::Detail;
use anyhow::{Context as _, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::{Builder, Uuid, Version};

#[cfg(test)]
mod tests;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PlanApproval {
    session: String,
    assistant: Uuid,
    cursor: u64,
    mode: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct PlanFollowUp {
    approval: PlanApproval,
    exit: Option<Exit>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Exit {
    from: String,
    #[serde(with = "Target")]
    target: Pick,
    client_action_id: Uuid,
}

#[derive(Serialize, Deserialize)]
#[serde(remote = "Pick", rename_all = "camelCase")]
enum Target {
    Mode(String),
    Config { id: String, value: String },
}

const STALE: &str = "This plan is no longer current. Review the latest turn before responding.";
const MODE_CHANGED: &str = "The chat mode changed. Review the plan before sending this response.";

impl PlanApproval {
    pub fn current<'a>(
        session: &str,
        detail: &Detail,
        mut outbox: impl Iterator<Item = &'a str>,
    ) -> Result<Self> {
        ensure!(detail.belongs_to(session) && pending(detail), STALE);
        let approval = Self {
            session: session.to_owned(),
            assistant: assistant(detail).context(STALE)?,
            cursor: detail.event_cursor,
            mode: detail.current_mode().map(str::to_owned),
        };
        approval.validate(detail, approval.cursor)?;
        let id = approval.message_id();
        ensure!(
            !outbox.any(|other| other.eq_ignore_ascii_case(&id)),
            "A response to this plan is already in the outbox. Retry or delete it there."
        );
        Ok(approval)
    }

    fn message_id(&self) -> String {
        Builder::from_bytes(self.assistant.into_bytes())
            .with_version(Version::Custom)
            .into_uuid()
            .to_string()
    }

    pub fn prompt(self, text: String, exit: Option<(String, Pick)>) -> Prompt {
        let exit = exit.map(|(from, target)| Exit {
            from,
            target,
            client_action_id: Uuid::new_v4(),
        });
        Prompt {
            message_id: self.message_id(),
            client_action_id: self.assistant,
            text,
            attachments: Vec::new(),
            delivery: Delivery::Steer,
            plan: Some(PlanFollowUp {
                approval: self,
                exit,
            }),
        }
    }

    pub(super) async fn dismiss(&self, api: &SessionApi) -> Result<()> {
        ensure!(api.runner.is_none() && self.session == api.session, STALE);
        let detail = self.read(api, self.cursor).await?;
        self.clear(api, detail).await?;
        Ok(())
    }

    async fn read(&self, api: &impl PlanSession, since: u64) -> Result<Detail> {
        let detail = api.read().await?;
        self.validate(&detail, since)?;
        ensure!(
            detail.update_gate.is_none(),
            "The harness is updating. Try again."
        );
        Ok(detail)
    }

    fn validate(&self, detail: &Detail, since: u64) -> Result<()> {
        ensure!(
            !detail.runner
                && detail.belongs_to(&self.session)
                && detail.session.harness_id == "codex"
                && detail.event_cursor >= since
                && assistant(detail) == Some(self.assistant)
                && !detail.running()
                && detail.pending_question.is_none(),
            STALE
        );
        ensure!(
            !detail.received(&self.message_id()),
            "This plan already has a response."
        );
        Ok(())
    }

    async fn clear(&self, api: &impl PlanSession, detail: Detail) -> Result<Detail> {
        if !pending(&detail) {
            return Ok(detail);
        }
        let result = api.clear().await;
        let after = self.read(api, detail.event_cursor).await?;
        if pending(&after) {
            result?;
            anyhow::bail!(STALE);
        }
        Ok(after)
    }
}

impl PlanFollowUp {
    pub(super) async fn send(&self, api: &SessionApi, prompt: &Prompt) -> Result<Receipt> {
        ensure!(
            api.runner.is_none() && self.approval.session == api.session,
            STALE
        );
        self.deliver(api, prompt).await
    }

    async fn deliver(&self, api: &impl PlanSession, prompt: &Prompt) -> Result<Receipt> {
        let approval = &self.approval;
        ensure!(
            prompt.delivery == Delivery::Steer
                && prompt.attachments.is_empty()
                && prompt.message_id == approval.message_id()
                && prompt.client_action_id == approval.assistant
                && self
                    .exit
                    .as_ref()
                    .is_none_or(|exit| exit.client_action_id != prompt.client_action_id),
            "Couldn’t verify the saved plan response."
        );
        let detail = approval.read(api, approval.cursor).await?;
        self.check_mode(&detail)?;
        let cleared = approval.clear(api, detail).await?;
        if let Some(exit) = self.check_mode(&cleared)? {
            let result = api.leave(exit).await;
            let after = approval.read(api, cleared.event_cursor).await?;
            ensure!(!pending(&after), STALE);
            match exit.state(&after)? {
                Mode::Target => {}
                Mode::Unknown => result?,
                Mode::Planning => {
                    result?;
                    anyhow::bail!(MODE_CHANGED);
                }
            }
        }
        api.post(prompt).await
    }

    fn check_mode(&self, detail: &Detail) -> Result<Option<&Exit>> {
        if let Some(exit) = &self.exit {
            return Ok((exit.state(detail)? != Mode::Target).then_some(exit));
        }
        ensure!(
            detail.current_mode() == self.approval.mode.as_deref(),
            MODE_CHANGED
        );
        Ok(None)
    }
}

#[derive(PartialEq, Eq)]
enum Mode {
    Planning,
    Target,
    Unknown,
}

impl Exit {
    fn state(&self, detail: &Detail) -> Result<Mode> {
        let (current, target) = match &self.target {
            Pick::Mode(id) => (detail.current_mode(), id),
            Pick::Config { id, value } => {
                let mode = detail.options().iter().find(|s| s.id == *id);
                ensure!(
                    detail.options().is_empty()
                        || mode.is_some_and(|s| s.mode() && s.offers(value)),
                    MODE_CHANGED
                );
                (mode.map(|s| s.current_value.as_str()), value)
            }
        };
        ensure!(
            !self.client_action_id.is_nil()
                && !target.is_empty()
                && !self.from.is_empty()
                && self.from != *target,
            MODE_CHANGED
        );
        match current {
            None => Ok(Mode::Unknown),
            Some(current) if current == self.from => Ok(Mode::Planning),
            Some(current) if current == target => Ok(Mode::Target),
            _ => anyhow::bail!(MODE_CHANGED),
        }
    }
}

fn assistant(detail: &Detail) -> Option<Uuid> {
    Uuid::parse_str(detail.last_assistant()?)
        .ok()
        .filter(|id| !id.is_nil())
}

fn pending(detail: &Detail) -> bool {
    detail.approvals().is_some_and(|request| request.approval)
}

trait PlanSession {
    async fn read(&self) -> Result<Detail>;
    async fn clear(&self) -> Result<()>;
    async fn leave(&self, exit: &Exit) -> Result<()>;
    async fn post(&self, prompt: &Prompt) -> Result<Receipt>;
}

impl PlanSession for SessionApi {
    async fn read(&self) -> Result<Detail> {
        self.detail(None).await
    }

    async fn clear(&self) -> Result<()> {
        self.client
            .delete::<Value>(&self.route("plan-approval"))
            .await?;
        Ok(())
    }

    async fn leave(&self, exit: &Exit) -> Result<()> {
        let options = self.apply(&exit.target, exit.client_action_id).await?;
        if let Pick::Config { id, value } = &exit.target
            && let Some(mode) = options.iter().find(|s| s.id == *id)
        {
            ensure!(mode.current_value == *value, MODE_CHANGED);
        }
        Ok(())
    }

    async fn post(&self, prompt: &Prompt) -> Result<Receipt> {
        self.post_prompt(prompt).await
    }
}
