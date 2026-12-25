use super::{ChatPane, Delivery, Outbox, OutboxSnapshot, Persistence, Prompt, SavedPrompt};
use crate::{
    ComposerDraft,
    outbox::{Attempt, Deliveries},
};
use anyhow::{Result, ensure};
use desktop_core::navigation::Session;
use gpui::{Context, Window};

const CHANGED: &str = "The chat changed while reconnecting. Check the message before retrying.";

pub struct WakeMessage {
    machine: String,
    session: String,
    saved: SavedPrompt,
    preview: String,
    runner: bool,
}

impl OutboxSnapshot {
    pub fn queue_wake(
        &mut self,
        machine: &str,
        session: &str,
        draft: &ComposerDraft,
        runner: bool,
    ) -> Result<WakeMessage> {
        let Some((text, _)) = draft.wake_text(runner) else {
            anyhow::bail!("Reconnect before editing this draft.")
        };
        let files = draft.wake_uploads().cloned().collect::<Vec<_>>();
        ensure!(
            !machine.is_empty()
                && !session.is_empty()
                && (!text.trim().is_empty() || !files.is_empty()),
            CHANGED
        );
        ensure!(
            (self.is_empty() && self.machine.is_empty() && self.session.is_empty())
                || self.belongs_to(machine, session),
            CHANGED
        );
        let prompt = Prompt::new(text.trim().to_owned(), files, Delivery::Queue);
        if runner {
            desktop_core::Client::validate_offline_runner_prompt(&super::Runner::prompt(&prompt)?)?;
        }
        let saved = SavedPrompt::capture(&prompt, std::iter::empty());
        let text = desktop_transcript::QuotedPrompt::from_prompt(&saved.text);
        let summary = match prompt.attachments.as_slice() {
            [] => String::new(),
            [only] => only.name.clone(),
            many => format!("{} attachments", many.len()),
        };
        let separator = if !summary.is_empty() && !text.text().is_empty() {
            " · "
        } else {
            ""
        };
        let preview = summary
            .chars()
            .chain(separator.chars())
            .chain(text.text().chars())
            .take(180)
            .map(|ch| if ch.is_whitespace() { ' ' } else { ch })
            .collect();
        self.machine = machine.to_owned();
        self.session = session.to_owned();
        self.messages.push(saved.clone());
        Ok(WakeMessage {
            machine: self.machine.clone(),
            session: self.session.clone(),
            saved,
            preview,
            runner,
        })
    }
}

impl WakeMessage {
    pub fn id(&self) -> uuid::Uuid {
        self.saved.client_action_id
    }

    pub fn preview(&self) -> &str {
        &self.preview
    }

    pub fn withdraw(&self, snapshot: &mut OutboxSnapshot) -> bool {
        if !snapshot.belongs_to(&self.machine, &self.session) {
            return false;
        }
        let Some(index) = snapshot
            .messages
            .iter()
            .position(|item| item == &self.saved)
        else {
            return false;
        };
        snapshot.messages.remove(index);
        true
    }

    pub fn pending(&self, snapshot: &OutboxSnapshot) -> bool {
        snapshot.belongs_to(&self.machine, &self.session) && snapshot.messages.contains(&self.saved)
    }

    fn activate(self, entries: &mut Deliveries, session: &Session) -> bool {
        let Some(entry) = entries.request(&self.saved.message_id) else {
            return false;
        };
        if self.session != session.id
            || !matches!(entry.state, Attempt::Failed(_))
            || !entry.files.is_empty()
            || SavedPrompt::capture(&entry.prompt, std::iter::empty()) != self.saved
        {
            return false;
        }
        entries.begin_wake(self.saved.message_id, session, self.runner)
    }
}

impl ChatPane {
    pub fn send_after_wake(
        &mut self,
        messages: Vec<WakeMessage>,
        session: &Session,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        if messages.is_empty()
            || messages.iter().any(|message| {
                self.session_id != message.session || self.api.client.is_runner() != message.runner
            })
            || self.bot.conversation()
        {
            return false;
        }
        let active = self.outbox.update(cx, |outbox, cx| {
            if !matches!(&outbox.persistence, Persistence::Bound { snapshot, .. } if messages.iter().all(|msg|msg.pending(snapshot)))
            {
                return false;
            }
            if !messages.into_iter().all(|message|message.activate(&mut outbox.entries, session)) {
                outbox.fail_wake(cx);
                return false;
            }
            cx.notify();
            true
        });
        if active && self.refresh_task.is_none() {
            self.refresh(w, cx);
        }
        active
    }
}

impl Outbox {
    pub(crate) fn fail_wake(&mut self, cx: &mut Context<Self>) {
        if self.entries.finish_wake(None) {
            self.drain(cx);
        }
    }
}

#[cfg(test)]
mod tests;
