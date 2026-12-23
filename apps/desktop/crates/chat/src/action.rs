use anyhow::{Result, ensure};
use desktop_core::{Client, segment};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

use crate::{
    config::Pick,
    question::Answers,
    session::{Attachment, Goal},
};

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Delivery {
    Steer,
    Queue,
}

impl Delivery {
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
    client_action_id: Uuid,
    pub text: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub attachments: Vec<Attachment>,
    pub delivery: Delivery,
}

impl Prompt {
    pub fn new(text: String, attachments: Vec<Attachment>, delivery: Delivery) -> Self {
        Self {
            message_id: Uuid::new_v4().to_string(),
            client_action_id: Uuid::new_v4(),
            text,
            attachments,
            delivery,
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Receipt {
    accepted: bool,
    #[serde(default)]
    pub steer_declined: bool,
}

pub(crate) enum Action {
    Stop,
    Pick(Pick),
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

pub(crate) enum Effect {
    Refresh,
    Saved,
    Removed(String),
    Open(String),
    Goal(Option<Goal>),
    Answered(Option<String>),
    Configured(Pick),
}

#[derive(Clone)]
pub(crate) struct SessionApi {
    pub client: Client,
    pub path: String,
}

impl SessionApi {
    pub fn new(client: Client, id: &str) -> Self {
        Self {
            client,
            path: format!("/v1/sessions/{}", segment(id)),
        }
    }
    fn route(&self, suffix: &str) -> String {
        format!("{}/{suffix}", self.path)
    }

    pub async fn send(&self, prompt: &Prompt) -> Result<Receipt> {
        let receipt: Receipt = self
            .client
            .post_prompt(&self.route("prompt"), prompt)
            .await?;
        ensure!(receipt.accepted, "The server didn’t accept this message.");
        Ok(receipt)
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
                self.apply(&pick).await?;
                return Ok(Effect::Configured(pick));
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
            Action::SendNow(id) => {
                client
                    .post::<Value>(&format!("{}/send-now", self.queue(&id)), &json!({}))
                    .await?;
            }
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

    async fn goal(&self, body: Value) -> Result<Effect> {
        let goal = self.client.post(&self.route("goal"), &body).await?;
        Ok(Effect::Goal(Some(goal)))
    }

    async fn apply(&self, pick: &Pick) -> Result<()> {
        if let Pick::Switch { harness, .. } = pick {
            self.client
                .patch::<Value>(&self.path, &json!({"harnessId":harness}))
                .await?;
        }
        let action_id = Uuid::new_v4();
        let (route, body) = match pick {
            Pick::Mode(mode) => ("mode", json!({"modeId":mode,"clientActionId":action_id})),
            Pick::Config { id, value } | Pick::Switch { id, value, .. } => (
                "config",
                json!({"configId":id,"value":value,"clientActionId":action_id}),
            ),
        };
        self.client.post::<Value>(&self.route(route), &body).await?;
        Ok(())
    }
}
