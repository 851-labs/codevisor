use anyhow::{Result, ensure};
use desktop_chat::ComposerDraft;
use desktop_core::{Client, segment};
use serde::Deserialize;
use serde_json::{Value, json};

pub(super) struct Delivery {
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
struct Goal {
    objective: String,
}

impl Delivery {
    pub async fn send(self, client: Client) -> Result<Option<ComposerDraft>> {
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

    fn body(&self) -> Value {
        if self.goal {
            json!({"objective": self.text, "clientActionId": self.action})
        } else {
            json!({"text": self.text, "clientActionId": self.action, "messageId": self.message, "attachments": self.files})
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
}
