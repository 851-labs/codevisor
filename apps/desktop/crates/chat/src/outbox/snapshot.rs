mod opening;
mod wake;
use super::{Deliveries, Outbox};
use crate::{
    ChatPane,
    action::{Delivery, Prompt},
    attachments::{Chip, FileStore, Upload},
    session::Runner,
    upload::MAX_FILES,
};
use gpui::{App, AppContext, Context, Entity};
pub use opening::{OpeningBatch, OpeningMessage};
use serde::{Deserialize, Serialize};
use uuid::Uuid;
pub use wake::WakeMessage;

#[cfg(test)]
mod tests;

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutboxSnapshot {
    machine: String,
    session: String,
    #[serde(default)]
    from_sequence: u64,
    messages: Vec<SavedPrompt>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SavedPrompt {
    message_id: String,
    client_action_id: Uuid,
    text: String,
    delivery: Delivery,
    uploads: Vec<Upload>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    plan: Option<crate::action::PlanFollowUp>,
}

struct Restored {
    prompt: Prompt,
    files: Vec<Chip>,
    reason: String,
}

#[derive(Default)]
pub(super) enum Persistence {
    #[default]
    Unbound,
    Bound {
        snapshot: OutboxSnapshot,
        save: Box<dyn Fn(&OutboxSnapshot)>,
    },
    Revoked,
}

impl OutboxSnapshot {
    pub fn is_empty(&self) -> bool {
        self.messages.is_empty()
    }

    pub fn staged_files(&self) -> impl Iterator<Item = &crate::staging::StagedFile> {
        self.messages
            .iter()
            .flat_map(|entry| entry.uploads.iter().filter_map(Upload::staged))
    }

    fn belongs_to(&self, machine: &str, session: &str) -> bool {
        self.machine == machine && self.session == session
    }
}

impl ChatPane {
    pub fn bind_outbox(
        &mut self,
        machine: &str,
        saved: Option<OutboxSnapshot>,
        save: impl Fn(&OutboxSnapshot) + 'static,
        cx: &mut Context<Self>,
    ) {
        if machine.trim().is_empty() || !self.outbox.read(cx).can_bind(machine) {
            return;
        }
        super::retire_replaced(machine, &self.api, cx);
        self.outbox.update(cx, |outbox, cx| {
            outbox.bind(
                machine,
                saved,
                self.file_store.as_ref(),
                Box::new(save),
                |chip| {
                    let file = cx.new(|_| chip);
                    Outbox::observe_upload(&file, cx);
                    file
                },
            );
            outbox.drain(cx);
        });
        self.confirm_bot_messages(cx);
        self.sync_bot_outbox(cx);
    }
}

impl Outbox {
    fn bind(
        &mut self,
        machine: &str,
        saved: Option<OutboxSnapshot>,
        store: Option<&FileStore>,
        save: Box<dyn Fn(&OutboxSnapshot)>,
        mut make_file: impl FnMut(Chip) -> Entity<Chip>,
    ) {
        let session = &self.api.session;
        match &mut self.persistence {
            Persistence::Revoked => return,
            Persistence::Bound {
                snapshot,
                save: current,
            } => {
                if snapshot.belongs_to(machine, session) {
                    *current = save;
                }
                return;
            }
            Persistence::Unbound => {}
        }
        let snapshot = saved
            .filter(|snapshot| snapshot.belongs_to(machine, session))
            .unwrap_or_else(|| OutboxSnapshot {
                machine: machine.into(),
                session: session.clone(),
                ..Default::default()
            });
        for message in &snapshot.messages {
            if let Some(restored) = message.restore(self.api.client.is_runner(), store) {
                let files = restored.files.into_iter().map(&mut make_file).collect();
                self.entries
                    .insert(restored.prompt, files, Some(restored.reason));
            }
        }
        if !snapshot.is_empty() {
            self.next_sequence = snapshot.from_sequence;
            self.scroll.scroll_to_bottom();
        }
        self.persistence = Persistence::Bound { snapshot, save };
    }

    fn can_bind(&self, machine: &str) -> bool {
        matches!(self.persistence, Persistence::Unbound)
            || self.bound_to(machine, &self.api.session)
    }

    pub(crate) fn active(&self) -> bool {
        !matches!(self.persistence, Persistence::Revoked)
    }

    pub(super) fn bound_to(&self, machine: &str, session: &str) -> bool {
        matches!(&self.persistence, Persistence::Bound { snapshot, .. } if snapshot.belongs_to(machine, session))
    }

    pub(super) fn persist(&mut self, cx: &App) {
        self.persistence
            .publish(&self.entries, self.next_sequence, |file| {
                Upload::capture(file.read(cx))
            });
    }

    pub(super) fn retry_from(&self) -> u64 {
        match &self.persistence {
            Persistence::Bound { snapshot, .. } => self.next_sequence.min(snapshot.from_sequence),
            _ => self.next_sequence,
        }
    }
}

impl Persistence {
    pub(super) fn rewind(&mut self) {
        if let Self::Bound { snapshot, save } = self
            && !snapshot.is_empty()
            && snapshot.from_sequence != 0
        {
            snapshot.from_sequence = 0;
            save(snapshot);
        }
    }

    fn publish(
        &mut self,
        entries: &Deliveries,
        from: u64,
        upload: impl Fn(&Entity<Chip>) -> Upload,
    ) {
        let Self::Bound { snapshot, save } = self else {
            return;
        };
        let messages = entries
            .undelivered()
            .map(|entry| SavedPrompt::capture(&entry.prompt, entry.files.iter().map(&upload)))
            .collect::<Vec<_>>();
        if messages == snapshot.messages {
            return;
        }
        if snapshot.is_empty() {
            snapshot.from_sequence = from;
        }
        snapshot.messages = messages;
        save(snapshot);
    }
}

impl SavedPrompt {
    fn capture(prompt: &Prompt, files: impl Iterator<Item = Upload>) -> Self {
        let mut uploads = files.collect::<Vec<_>>();
        if uploads.is_empty() {
            uploads.extend(prompt.attachments.iter().cloned().map(Upload::Completed));
        }
        Self {
            message_id: prompt.message_id.clone(),
            client_action_id: prompt.client_action_id,
            text: prompt.text.clone(),
            delivery: prompt.delivery,
            plan: prompt.plan.clone(),
            uploads,
        }
    }

    fn restore(&self, runner: bool, store: Option<&FileStore>) -> Option<Restored> {
        let valid_id = if runner {
            Runner::valid_message_id(&self.message_id)
        } else {
            !self.message_id.trim().is_empty()
        };
        if !valid_id
            || (self.plan.is_some()
                && (runner || !self.uploads.is_empty() || self.delivery.is_bot()))
            || self.client_action_id.is_nil()
            || self.uploads.len() > MAX_FILES
            || (self.text.trim().is_empty() && self.uploads.is_empty())
        {
            return None;
        }
        let mut prompt = Prompt {
            message_id: self.message_id.clone(),
            client_action_id: self.client_action_id,
            text: self.text.clone(),
            delivery: self.delivery,
            plan: self.plan.clone(),
            attachments: Vec::new(),
        };
        let mut pending = false;
        for upload in &self.uploads {
            match upload {
                Upload::Completed(file) => prompt.attachments.push(file.clone()),
                Upload::Staged { .. } | Upload::Interrupted(_) => pending = true,
            }
        }
        if !pending {
            return Some(Restored {
                prompt,
                files: Vec::new(),
                reason: "Delivery wasn’t confirmed. Try again to check.".into(),
            });
        }
        let files = self
            .uploads
            .iter()
            .map(|upload| upload.restore(store, true))
            .collect::<Vec<_>>();
        if self.delivery.is_bot() {
            prompt.attachments = files
                .iter()
                .enumerate()
                .map(|(index, file)| file.pending_attachment(&self.message_id, index))
                .collect();
        }
        let missing: Vec<_> = files
            .iter()
            .filter(|f| f.needs_file())
            .map(Chip::display_name)
            .collect();
        let reason = if missing.is_empty() {
            "Upload interrupted. Retry to finish uploading the saved files.".into()
        } else {
            format!(
                "Upload interrupted. Choose {} again to retry.",
                missing.join(", ")
            )
        };
        Some(Restored {
            prompt,
            files,
            reason,
        })
    }
}
