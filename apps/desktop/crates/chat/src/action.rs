mod plan;

pub(crate) use plan::{PlanApproval, PlanFollowUp};

use anyhow::{Result, ensure};
use desktop_core::{Client, ServerError, segment};
use reqwest::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

use crate::{
    Setting,
    config::Pick,
    model_change::{AppliedModel, ModelChange},
    question::Answers,
    session::{Attachment, Detail, Goal, Queued, Runner, RunnerRead},
};

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase", rename_all_fields = "camelCase")]
pub(crate) enum Delivery {
    Bot { after_sequence: Option<u64> },
    Steer,
    Queue,
}

impl Delivery {
    pub fn is_bot(&self) -> bool {
        matches!(self, Self::Bot { .. })
    }

    pub fn resolve(running: bool, steering: bool, queue: bool) -> Self {
        if running && (queue || !steering) {
            Self::Queue
        } else {
            Self::Steer
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Prompt {
    pub message_id: String,
    pub client_action_id: Uuid,
    pub text: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub attachments: Vec<Attachment>,
    #[serde(skip_serializing_if = "Delivery::is_bot")]
    pub delivery: Delivery,
    #[serde(skip)]
    pub plan: Option<PlanFollowUp>,
}

impl Prompt {
    pub fn new(text: String, attachments: Vec<Attachment>, delivery: Delivery) -> Self {
        let message = Uuid::new_v4();
        Self {
            message_id: message.to_string(),
            client_action_id: if delivery.is_bot() {
                message
            } else {
                Uuid::new_v4()
            },
            text,
            attachments,
            delivery,
            plan: None,
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Placement {
    Sent,
    Steered,
    Queued,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Receipt {
    accepted: bool,
    session_id: Option<String>,
    queue_item_id: Option<String>,
    delivered: Option<String>,
    #[serde(default)]
    pub steer_declined: bool,
}

impl Receipt {
    fn validate(&self, session: &str, message: &str) -> Result<()> {
        ensure!(self.accepted, "The server didn’t accept this message.");
        ensure!(
            self.session_id
                .as_deref()
                .is_none_or(|id| id.eq_ignore_ascii_case(session))
                && self
                    .queue_item_id
                    .as_deref()
                    .is_none_or(|id| id.eq_ignore_ascii_case(message)),
            "The server acknowledged a different message."
        );
        Ok(())
    }

    fn runner(mut self, session: &str, message: &str, priority: bool) -> Result<Self> {
        let valid = match (self.delivered.as_deref(), self.queue_item_id.as_deref()) {
            (Some("sent"), None) => !priority,
            (Some("sent" | "queued"), Some(id)) => id == message,
            _ => false,
        };
        ensure!(
            self.accepted && self.session_id.as_deref() == Some(session) && valid,
            "Couldn’t verify delivery on this runner."
        );
        self.steer_declined = false;
        Ok(self)
    }

    pub fn placement(&self, requested: Delivery) -> Placement {
        match self.delivered.as_deref() {
            Some("sent") => Placement::Sent,
            Some("steered") => Placement::Steered,
            Some("queued") => Placement::Queued,
            _ if self.steer_declined || requested == Delivery::Queue => Placement::Queued,
            _ => Placement::Steered,
        }
    }
}

pub(crate) enum Action {
    Stop,
    Pick(Pick),
    ChooseModel(ModelChange),
    Fork,
    Goal(String),
    Pause(bool),
    ClearGoal,
    Answer {
        id: String,
        answers: Option<Answers>,
        exit: Option<Pick>,
    },
    Plan {
        exit: Option<Pick>,
        follow_up: Option<String>,
    },
    DismissPlan(PlanApproval),
    Update {
        id: String,
        text: String,
        attachments: Vec<Attachment>,
    },
    Remove(String),
    SendNow(String),
    Reorder(Vec<String>),
    CancelResume,
}

#[derive(Clone, Copy)]
pub(crate) enum SteerAction {
    SendNow,
    Delete,
}

pub(crate) enum Effect {
    Refresh,
    Saved,
    Removed(String),
    Open(String),
    Goal(Option<Goal>),
    Answered(Option<String>),
    AnswerQueued(String),
    Configured(Pick, Vec<Setting>),
    ModelChanged(AppliedModel),
}

#[derive(Clone)]
pub(crate) struct SessionApi {
    pub client: Client,
    pub path: String,
    pub session: String,
    runner: Option<Runner>,
}

impl SessionApi {
    pub fn new(client: Client, id: &str) -> Self {
        Self {
            runner: client.is_runner().then(Runner::default),
            client,
            path: format!("/v1/sessions/{}", segment(id)),
            session: id.to_owned(),
        }
    }
    fn route(&self, suffix: &str) -> String {
        format!("{}/{suffix}", self.path)
    }

    pub async fn detail(&self, read: Option<RunnerRead>) -> Result<Detail> {
        let mut detail = match &self.runner {
            Some(runner) => runner.detail(self).await,
            None => self.client.get(&self.path).await,
        }?;
        detail.read = read;
        Ok(detail)
    }

    pub async fn visible_queue(&self) -> Result<Vec<Queued>> {
        let items: Vec<Queued> = self.client.get(&self.route("queue")).await?;
        Queued::validate(&items, &self.session, self.runner.is_some())?;
        Ok(items)
    }

    pub async fn send(&self, prompt: &Prompt) -> Result<Receipt> {
        if let Some(plan) = &prompt.plan {
            return plan.send(self, prompt).await;
        }
        self.post_prompt(prompt).await
    }

    async fn post_prompt(&self, prompt: &Prompt) -> Result<Receipt> {
        let path = self.route("prompt");
        if self.runner.is_some() {
            let body = Runner::prompt(prompt)?;
            self.client.verify_runner().await?;
            let receipt: Receipt = self.client.post_prompt(&path, &body).await?;
            return receipt.runner(&self.session, &prompt.message_id, false);
        }
        let receipt: Receipt = self.client.post_prompt(&path, prompt).await?;
        receipt.validate(&self.session, &prompt.message_id)?;
        Ok(receipt)
    }

    pub async fn send_app(&self, prompt: &crate::plugin_app::AppPrompt) -> Result<()> {
        ensure!(
            self.runner.is_none(),
            "Runner chats don’t support app messages."
        );
        let receipt: Receipt = self.client.post(&self.route("prompt"), prompt).await?;
        ensure!(
            receipt.accepted,
            "The server didn’t accept the app message."
        );
        Ok(())
    }

    pub async fn execute(&self, action: Action) -> Result<Effect> {
        let client = &self.client;
        let action = if self.runner.is_some() {
            let action = Runner::action(action)?;
            if let Action::SendNow(id) = &action {
                Queued::runner_priority(&self.visible_queue().await?, id)?;
            }
            client.verify_runner().await?;
            action
        } else {
            action
        };
        let action_id = Uuid::new_v4();
        match action {
            Action::Stop => {
                client
                    .post::<Value>(&self.route("cancel"), &json!({"clientActionId":action_id}))
                    .await?;
            }
            Action::Pick(pick) => {
                let options = self.apply(&pick, action_id).await?;
                return Ok(Effect::Configured(pick, options));
            }
            Action::ChooseModel(change) => {
                return Ok(Effect::ModelChanged(change.apply(self).await?));
            }
            Action::Fork => {
                #[derive(Deserialize)]
                struct Fork {
                    id: String,
                }
                let session: Fork = client.post(&self.route("fork"), &json!({})).await?;
                return Ok(Effect::Open(session.id));
            }
            Action::Goal(objective) => {
                return self
                    .goal(json!({"objective":objective,"clientActionId":action_id}))
                    .await;
            }
            Action::Pause(paused) => {
                let status = if paused { "paused" } else { "active" };
                return self
                    .goal(json!({"status":status,"clientActionId":action_id}))
                    .await;
            }
            Action::ClearGoal => {
                client.delete::<Value>(&self.route("goal")).await?;
                return Ok(Effect::Goal(None));
            }
            Action::CancelResume => {
                client.delete::<Value>(&self.route("auto-resume")).await?;
            }
            Action::Answer { id, answers, exit } => {
                if let Some(pick) = exit {
                    self.apply(&pick, Uuid::new_v4()).await?;
                }
                let body = match answers {
                    Some(entries) => {
                        json!({"outcome":"answered","answers":entries,"clientActionId":action_id})
                    }
                    None => json!({"outcome":"cancelled","clientActionId":action_id}),
                };
                let route = self.route(&format!("questions/{}/answer", segment(&id)));
                let result = client.post::<Value>(&route, &body).await?;
                if self.runner.is_some() {
                    return Runner::answer(id, result);
                }
                return Ok(Effect::Answered(Some(id)));
            }
            Action::Plan { .. } => {
                anyhow::bail!("Submit this plan response through the chat outbox.");
            }
            Action::DismissPlan(approval) => {
                approval.dismiss(self).await?;
            }
            Action::Update {
                id,
                text,
                attachments,
            } => {
                client
                    .patch::<Value>(
                        &self.queue(&id),
                        &json!({"text":text,"attachments":attachments}),
                    )
                    .await?;
                return Ok(Effect::Saved);
            }
            Action::Remove(id) => {
                client.delete::<Value>(&self.queue(&id)).await?;
                return Ok(Effect::Removed(id));
            }
            Action::SendNow(id) if self.runner.is_some() => {
                let path = format!("{}/send-now", self.queue(&id));
                let receipt: Receipt = client.post(&path, &json!({})).await?;
                receipt.runner(&self.session, &id, true)?;
            }
            Action::SendNow(id) => return self.steer(id, SteerAction::SendNow).await,
            Action::Reorder(ids) => {
                client
                    .patch::<Value>(&self.route("queue"), &json!({"queueItemIds":ids}))
                    .await?;
            }
        }
        Ok(Effect::Refresh)
    }

    fn queue(&self, id: &str) -> String {
        self.route(&format!("queue/{}", segment(id)))
    }

    pub async fn steer(&self, id: String, action: SteerAction) -> Result<Effect> {
        ensure!(
            self.runner.is_none(),
            "This runner doesn’t support steering."
        );
        let path = self.queue(&id);
        let response = match action {
            SteerAction::SendNow => {
                self.client
                    .post::<Value>(&format!("{path}/send-now"), &json!({}))
                    .await
            }
            SteerAction::Delete => self.client.delete::<Value>(&path).await,
        };
        action.effect(id, response)
    }

    async fn goal(&self, body: Value) -> Result<Effect> {
        let goal = self.client.post(&self.route("goal"), &body).await?;
        Ok(Effect::Goal(Some(goal)))
    }

    async fn apply(&self, pick: &Pick, action_id: Uuid) -> Result<Vec<Setting>> {
        match pick {
            Pick::Mode(mode) => {
                let body = json!({"modeId":mode,"clientActionId":action_id});
                self.client
                    .post::<Value>(&self.route("mode"), &body)
                    .await?;
                Ok(Vec::new())
            }
            Pick::Config { id, value } => self.configure_with_id(id, value, action_id).await,
        }
    }

    pub(crate) async fn configure(&self, id: &str, value: &str) -> Result<Vec<Setting>> {
        self.configure_with_id(id, value, Uuid::new_v4()).await
    }

    async fn configure_with_id(
        &self,
        id: &str,
        value: &str,
        action_id: Uuid,
    ) -> Result<Vec<Setting>> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Reply {
            #[serde(default)]
            config_options: Vec<Setting>,
        }
        let body = json!({"configId":id,"value":value,"clientActionId":action_id});
        let reply: Reply = self.client.post(&self.route("config"), &body).await?;
        Ok(reply.config_options)
    }
}

impl SteerAction {
    fn effect(self, id: String, response: Result<Value>) -> Result<Effect> {
        match response {
            Ok(_) => Ok(match self {
                Self::SendNow => Effect::Refresh,
                Self::Delete => Effect::Removed(id),
            }),
            Err(error) => {
                let raced = match self {
                    Self::SendNow => StatusCode::NOT_FOUND,
                    Self::Delete => StatusCode::CONFLICT,
                };
                if error
                    .downcast_ref::<ServerError>()
                    .is_some_and(|e| e.status == raced)
                {
                    Ok(Effect::Refresh)
                } else {
                    Err(error)
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn acknowledgements_must_match_the_message_and_session_when_supplied() {
        let receipt = |body| serde_json::from_value::<Receipt>(body).unwrap();
        let accepted = receipt(json!({"accepted":true, "sessionId":"CHAT", "queueItemId":"SENT"}));
        assert!(accepted.validate("chat", "sent").is_ok());
        assert!(accepted.validate("other", "sent").is_err());
        assert!(accepted.validate("chat", "other").is_err());
        assert!(
            receipt(json!({"accepted":true, "sessionId":"chat"}))
                .validate("chat", "sent")
                .is_ok()
        );
        assert!(
            receipt(json!({"accepted":false}))
                .validate("chat", "sent")
                .is_err()
        );
    }

    #[test]
    fn a_runner_reports_actual_placement_without_warning_about_steering() {
        let receipt = |delivery: &str, item: Option<&str>, priority: bool| {
            serde_json::from_value::<Receipt>(json!({
                "sessionId":"chat","accepted":true,"delivered":delivery,
                "steerDeclined":true,"queueItemId":item
            }))
            .unwrap()
            .runner("chat", "a", priority)
        };
        let sent = receipt("sent", None, false).unwrap();
        assert!(sent.placement(Delivery::Queue) == Placement::Sent);
        assert!(!sent.steer_declined);
        let queued = receipt("queued", Some("a"), true).unwrap();
        assert!(queued.placement(Delivery::Steer) == Placement::Queued);
        assert!(!queued.steer_declined);
        assert!(receipt("sent", Some("a"), true).is_ok());
        assert!(receipt("sent", None, true).is_err());
        for priority in [false, true] {
            assert!(receipt("sent", Some("A"), priority).is_err());
            assert!(receipt("queued", Some("A"), priority).is_err());
            assert!(receipt("queued", None, priority).is_err());
            assert!(receipt("steered", None, priority).is_err());
        }
    }

    #[test]
    fn only_a_successful_withdrawal_removes_the_pending_message() {
        let deleted = SteerAction::Delete.effect("message".into(), Ok(Value::Null));
        assert!(matches!(deleted, Ok(Effect::Removed(id)) if id == "message"));
        let sent = SteerAction::SendNow.effect("message".into(), Ok(json!({"accepted":true})));
        assert!(matches!(sent, Ok(Effect::Refresh)));
    }

    #[test]
    fn only_the_expected_queue_races_are_quiet() {
        let response = |status| {
            Err(ServerError {
                status,
                message: String::new(),
            }
            .into())
        };
        let send = |status| SteerAction::SendNow.effect("id".into(), response(status));
        let delete = |status| SteerAction::Delete.effect("id".into(), response(status));
        assert!(matches!(send(StatusCode::NOT_FOUND), Ok(Effect::Refresh)));
        assert!(matches!(delete(StatusCode::CONFLICT), Ok(Effect::Refresh)));
        assert!(send(StatusCode::CONFLICT).is_err());
        assert!(delete(StatusCode::NOT_FOUND).is_err());
        assert!(delete(StatusCode::INTERNAL_SERVER_ERROR).is_err());
    }
}
