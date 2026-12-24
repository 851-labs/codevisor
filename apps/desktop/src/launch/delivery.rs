use anyhow::{Result, ensure};
use desktop_chat::ComposerDraft;
use desktop_core::{Client, segment};
use serde::Deserialize;
use serde_json::{Value, json};

pub(super) enum Destination {
    Server,
    Runner(String),
    Received,
}

pub(super) struct Delivery {
    pub destination: Destination,
    pub session: String,
    pub action: String,
    pub mode_action: uuid::Uuid,
    pub message: String,
    pub text: String,
    pub goal: bool,
    pub mode: Option<String>,
    pub files: Vec<Value>,
}

#[derive(Deserialize)]
struct Receipt {
    accepted: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RunnerReceipt {
    accepted: bool,
    session_id: String,
    delivered: String,
    queue_item_id: Option<String>,
}

impl RunnerReceipt {
    fn validate(self, session: &str, message: &str) -> Result<()> {
        let received = match self.delivered.as_str() {
            "sent" => self.queue_item_id.is_none(),
            "queued" => self.queue_item_id.as_deref() == Some(message),
            _ => false,
        };
        ensure!(
            self.accepted && self.session_id == session && received,
            "The runner didn’t confirm this message. Retry to check delivery."
        );
        Ok(())
    }
}

#[derive(Deserialize)]
struct Goal {
    objective: String,
}

pub(super) fn prompt(text: &str, action: &str, message: &str, files: &[Value]) -> Value {
    json!({"text": text, "clientActionId": action, "messageId": message, "attachments": files})
}

impl Delivery {
    pub(super) async fn check_side_chat(
        &mut self,
        tab: &super::Existing,
        client: &Client,
        server: &str,
        ids: &super::Identity,
    ) -> Result<()> {
        use super::promotion::{Started, State};
        client.verify_connection().await?;
        tab.bound(client, server, ids).await?;
        let goal = self.goal.then_some(self.text.as_str());
        match tab.check_session(client, server, ids, goal).await? {
            State::Available => {}
            State::Received => self.destination = Destination::Received,
            State::Started => return Err(Started.into()),
        }
        Ok(())
    }

    pub async fn send(self, client: Client) -> Result<Option<ComposerDraft>> {
        match &self.destination {
            Destination::Received => return self.follow_up(),
            Destination::Runner(device) => {
                self.send_to_runner(&client, device).await?;
                return Ok(None);
            }
            Destination::Server => ensure!(!client.is_runner(), "The chat destination changed."),
        }
        let follow_up = self.follow_up()?;
        let base = format!("/v1/sessions/{}", segment(&self.session));
        if let Some(mode) = &self.mode {
            let body = json!({"modeId": mode, "clientActionId": self.mode_action});
            client.post::<Value>(&format!("{base}/mode"), &body).await?;
        }
        if self.goal {
            let goal = client
                .post::<Goal>(&format!("{base}/goal"), &self.body())
                .await?;
            ensure!(
                !goal.objective.trim().is_empty(),
                "The server didn’t accept this goal."
            );
        } else {
            let receipt = client
                .post_prompt::<Receipt>(&format!("{base}/prompt"), &self.body())
                .await?;
            ensure!(receipt.accepted, "The server didn’t accept this message.");
        }
        Ok(follow_up)
    }

    async fn send_to_runner(&self, client: &Client, device: &str) -> Result<()> {
        ensure!(
            client.runner_device() == Some(device),
            "Reconnect the original runner to send this chat."
        );
        ensure!(
            !self.goal && self.mode.is_none() && self.files.is_empty(),
            "The runner only supports text prompts."
        );
        client.verify_runner().await?;
        let path = format!("/v1/sessions/{}/prompt", segment(&self.session));
        client
            .post_prompt::<RunnerReceipt>(&path, &self.body())
            .await?
            .validate(&self.session, &self.message)
    }

    fn body(&self) -> Value {
        if self.goal {
            json!({"objective": self.text, "clientActionId": self.action})
        } else {
            prompt(&self.text, &self.action, &self.message, &self.files)
        }
    }

    fn follow_up(&self) -> Result<Option<ComposerDraft>> {
        if !self.goal || self.files.is_empty() {
            return Ok(None);
        }
        Ok(Some(serde_json::from_value(
            json!({"attachments": self.files}),
        )?))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn delivery(goal: bool) -> Delivery {
        Delivery {
            destination: Destination::Server,
            session: "side".into(),
            message: "message".into(),
            action: "attempt".into(),
            mode_action: uuid::Uuid::nil(),
            text: "Ship this change".into(),
            mode: None,
            goal,
            files: vec![
                json!({"fileId":"note","name":"note.md","mimeType":"text/markdown","sizeBytes":4,"kind":"file"}),
            ],
        }
    }

    #[test]
    fn goals_only_set_the_objective_and_keep_attachments_for_the_follow_up() {
        let goal = delivery(true);
        assert_eq!(
            goal.body(),
            json!({"objective":"Ship this change","clientActionId":"attempt"})
        );
        let follow_up = goal.follow_up().unwrap().unwrap();
        assert!(!follow_up.is_empty());
        let saved = serde_json::to_value(follow_up).unwrap();
        assert_eq!(saved["attachments"], json!(goal.files));
        assert_eq!(saved["prompt"], "");
        assert_eq!(saved["goal"], "off");
    }

    #[test]
    fn normal_delivery_keeps_message_and_action_ids_and_all_attachments() {
        let prompt = delivery(false);
        assert_eq!(
            prompt.body(),
            json!({"text":"Ship this change","clientActionId":"attempt","messageId":"message","attachments":prompt.files})
        );
        assert!(prompt.follow_up().unwrap().is_none());
    }

    #[test]
    fn runner_receipts_must_confirm_this_session_and_queued_message() {
        let validate =
            |value| serde_json::from_value::<RunnerReceipt>(value)?.validate("chat", "message");
        let sent = json!({"accepted":true,"sessionId":"chat","delivered":"sent"});
        let queued = json!({"accepted":true,"sessionId":"chat","delivered":"queued","queueItemId":"message"});
        assert!(validate(sent).is_ok());
        assert!(validate(queued.clone()).is_ok());
        for (field, wrong) in [
            ("accepted", json!(false)),
            ("sessionId", json!("CHAT")),
            ("delivered", json!("steered")),
            ("queueItemId", json!("other")),
            ("queueItemId", Value::Null),
        ] {
            let mut receipt = queued.clone();
            receipt[field] = wrong;
            assert!(validate(receipt).is_err(), "{field}");
        }
    }
}
