use super::{Delivery, Outbox, OutboxSnapshot, Persistence, Prompt, SavedPrompt};
use crate::{AttachmentStore, attachments::Chip, staging::StagedFile, upload::MAX_FILES};
use crate::{BotState, action::SessionApi, composer::QuoteLinks};
use desktop_core::Client;
use gpui::{App, AppContext};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use uuid::Uuid;

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OpeningMessage {
    id: Uuid,
    action: Uuid,
    pub text: String,
    #[serde(default, skip_serializing_if = "QuoteLinks::is_implicit")]
    pub links: QuoteLinks,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub files: Vec<StagedFile>,
}

impl OpeningMessage {
    pub fn new(text: String, links: QuoteLinks) -> Self {
        Self {
            id: Uuid::new_v4(),
            action: Uuid::new_v4(),
            text,
            links,
            files: Vec::new(),
        }
    }

    pub fn id(&self) -> Uuid {
        self.id
    }

    fn prompt(&self) -> Prompt {
        Prompt {
            message_id: self.id.to_string(),
            client_action_id: self.action,
            text: self.text.trim().to_owned(),
            attachments: Vec::new(),
            delivery: Delivery::Queue,
            plan: None,
        }
    }
}

pub struct OpeningBatch {
    api: SessionApi,
    store: Option<AttachmentStore>,
    snapshot: OutboxSnapshot,
    prompts: Vec<Prompt>,
}

fn messages(queue: &[OpeningMessage], runner: bool) -> Option<Vec<Prompt>> {
    let mut ids = HashSet::new();
    let mut prompts = Vec::with_capacity(queue.len());
    for entry in queue {
        let prompt = entry.prompt();
        if prompt.text.is_empty() && entry.files.is_empty()
            || entry.files.len() > MAX_FILES
            || runner
                && crate::validate_runner_message(&prompt.text, !entry.files.is_empty()).is_err()
            || [entry.id, entry.action]
                .into_iter()
                .any(|id| id.is_nil() || !ids.insert(id))
        {
            return None;
        }
        prompts.push(prompt);
    }
    Some(prompts)
}

impl OpeningBatch {
    pub fn new(
        client: Client,
        machine: String,
        session: &str,
        queue: &[OpeningMessage],
        store: Option<AttachmentStore>,
    ) -> Option<Self> {
        if machine.is_empty() || session.is_empty() || queue.is_empty() {
            return None;
        }
        let prompts = messages(queue, client.is_runner())?;
        let snapshot = OutboxSnapshot {
            machine,
            session: session.to_owned(),
            messages: prompts
                .iter()
                .zip(queue)
                .map(|(prompt, entry)| {
                    let uploads = entry
                        .files
                        .iter()
                        .map(|file| store.as_ref()?.staged(file))
                        .collect::<Option<Vec<_>>>()?;
                    Some(SavedPrompt::capture(prompt, uploads.into_iter()))
                })
                .collect::<Option<Vec<_>>>()?,
            ..Default::default()
        };
        Some(Self {
            api: SessionApi::new(client, session),
            store,
            snapshot,
            prompts,
        })
    }

    pub fn snapshot(&self) -> &OutboxSnapshot {
        &self.snapshot
    }

    pub fn submit(self, save: impl Fn(&OutboxSnapshot) + 'static, cx: &mut App) {
        let Self {
            api,
            store,
            snapshot,
            prompts,
        } = self;
        let outbox = Outbox::obtain(&api, cx);
        let current = outbox.read(cx);
        if !current.can_bind(&snapshot.machine)
            || !current.entries.is_empty()
            || !matches!(current.bot, BotState::Loading | BotState::Ordinary)
        {
            return;
        }
        super::super::retire_replaced(&snapshot.machine, &api, cx);
        outbox.update(cx, |outbox, cx| {
            for (prompt, saved) in prompts.into_iter().zip(&snapshot.messages) {
                let chips = saved
                    .uploads
                    .iter()
                    .map(|upload| {
                        let chip = cx.new(|_| upload.restore(store.as_ref(), false));
                        Chip::resume_staged(&chip, &api.client, cx);
                        Outbox::observe_upload(&chip, cx);
                        chip
                    })
                    .collect();
                outbox.entries.push(prompt, chips);
            }
            outbox.persistence = Persistence::Bound {
                snapshot,
                save: Box::new(save),
            };
            outbox.bot = BotState::Ordinary;
            outbox.scroll.scroll_to_bottom();
            outbox.drain(cx);
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn message(text: &str) -> OpeningMessage {
        OpeningMessage::new(text.to_owned(), QuoteLinks::default())
    }

    #[test]
    fn attachment_only_follow_ups_require_a_file_store_and_an_ordinary_chat() {
        let mut entry = message("");
        let file = StagedFile {
            id: Uuid::from_u128(3),
            name: "file.txt".into(),
        };
        entry.files.push(file.clone());
        let mut entries = [message("first"), entry];
        assert!(messages(&entries, true).is_none());
        assert_eq!(messages(&entries, false).unwrap().len(), 2);
        let client = Client::new("https://example.invalid", None).unwrap();
        assert!(OpeningBatch::new(client, "peer".into(), "session", &entries, None).is_none());
        entries[1].files.resize(MAX_FILES + 1, file);
        assert!(messages(&entries, false).is_none());
    }

    #[test]
    fn pending_messages_keep_ids_order_and_explicit_queue_delivery_through_restart() {
        let queue = [message(" one "), message("two")];
        let bytes = serde_json::to_vec(&queue).unwrap();
        let restored: Vec<OpeningMessage> = serde_json::from_slice(&bytes).unwrap();
        for runner in [false, true] {
            let prompts = messages(&restored, runner).unwrap();
            assert_eq!(prompts.len(), 2);
            for (prompt, original) in prompts.iter().zip(&queue) {
                assert_eq!(prompt.message_id, original.id.to_string());
                assert_eq!(prompt.client_action_id, original.action);
                assert_eq!(prompt.delivery, Delivery::Queue);
                assert_eq!(prompt.text, original.text.trim());
                assert!(prompt.attachments.is_empty());
                assert!(prompt.plan.is_none());
                let restored = SavedPrompt::capture(prompt, std::iter::empty())
                    .restore(runner, None)
                    .unwrap();
                assert_eq!(prompt.message_id, restored.prompt.message_id);
                assert!(!restored.reason.is_empty());
            }
        }
    }

    #[test]
    fn duplicate_actions_or_invalid_restored_messages_never_release_part_of_a_batch() {
        let one = message("first");
        let mut two = message("second");
        two.action = one.action;
        assert!(messages(&[one.clone(), two], false).is_none());
        assert!(messages(&[one.clone(), one], true).is_none());
        assert!(messages(&[message("ok"), message(" ")], false).is_none());
        assert!(messages(&[message("\u{feff}")], true).is_none());
    }
}
