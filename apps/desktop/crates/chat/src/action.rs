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
    session::{Attachment, Detail, Goal, Queued},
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
    Configured(Pick, Vec<Setting>),
    ModelChanged(AppliedModel),
}

#[derive(Clone)]
pub(crate) struct SessionApi {
    pub client: Client,
    pub path: String,
    pub session: String,
}

impl SessionApi {
    pub fn new(client: Client, id: &str) -> Self {
        Self {
            client,
            path: format!("/v1/sessions/{}", segment(id)),
            session: id.to_owned(),
        }
    }
    fn route(&self, suffix: &str) -> String {
        format!("{}/{suffix}", self.path)
    }

    pub async fn visible_queue(&self) -> Result<Vec<Queued>> {
        let items: Vec<Queued> = self.client.get(&self.route("queue")).await?;
        ensure!(
            items.iter().all(|item| item.belongs_to(&self.session)),
            "Queue does not belong to this chat."
        );
        Ok(items)
    }

    pub async fn delivery_snapshot(&self, message: &str, from: Option<u64>) -> Result<Detail> {
        let queue = self.visible_queue().await?;
        let mut detail: Detail = self.client.get(&self.path).await?;
        ensure!(
            detail.session.id.eq_ignore_ascii_case(&self.session),
            "Session does not belong to this chat."
        );
        detail.prompt_queue.extend(queue);
        if let Some(from) = from
            && !detail.received(message)
            && let Some(gap) = detail.gap(from)?
        {
            detail.earlier_echoes = gap.read(self).await?;
        }
        Ok(detail)
    }

    pub async fn send(&self, prompt: &Prompt) -> Result<Receipt> {
        let receipt: Receipt = self
            .client
            .post_prompt(&self.route("prompt"), prompt)
            .await?;
        receipt.validate(&self.session, &prompt.message_id)?;
        Ok(receipt)
    }

    pub async fn send_app(&self, prompt: &crate::plugin_app::AppPrompt) -> Result<()> {
        let receipt: Receipt = self.client.post(&self.route("prompt"), prompt).await?;
        ensure!(
            receipt.accepted,
            "The server didn’t accept the app message."
        );
        Ok(())
    }

    pub async fn execute(&self, action: Action) -> Result<Effect> {
        let client = &self.client;
        let action_id = Uuid::new_v4();
        match action {
            Action::Stop => {
                client
                    .post::<Value>(&self.route("cancel"), &json!({"clientActionId":action_id}))
                    .await?;
            }
            Action::Pick(pick) => {
                let options = self.apply(&pick).await?;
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
                    self.apply(&pick).await?;
                }
                let body = match answers {
                    Some(entries) => {
                        json!({"outcome":"answered","answers":entries,"clientActionId":action_id})
                    }
                    None => json!({"outcome":"cancelled","clientActionId":action_id}),
                };
                let route = self.route(&format!("questions/{}/answer", segment(&id)));
                client.post::<Value>(&route, &body).await?;
                return Ok(Effect::Answered(None));
            }
            Action::Plan { exit, follow_up } => {
                if let Some(pick) = exit {
                    self.apply(&pick).await?;
                }
                client.delete::<Value>(&self.route("plan-approval")).await?;
                return Ok(Effect::Answered(follow_up));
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

    async fn apply(&self, pick: &Pick) -> Result<Vec<Setting>> {
        match pick {
            Pick::Mode(mode) => {
                let body = json!({"modeId":mode,"clientActionId":Uuid::new_v4()});
                self.client
                    .post::<Value>(&self.route("mode"), &body)
                    .await?;
                Ok(Vec::new())
            }
            Pick::Config { id, value } => self.configure(id, value).await,
        }
    }

    pub(crate) async fn configure(&self, id: &str, value: &str) -> Result<Vec<Setting>> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Reply {
            #[serde(default)]
            config_options: Vec<Setting>,
        }
        let body = json!({"configId":id,"value":value,"clientActionId":Uuid::new_v4()});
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
