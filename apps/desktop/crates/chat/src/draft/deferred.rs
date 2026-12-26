use desktop_transcript::QuotedPrompt;

use super::DraftState;
use crate::BotState;

#[derive(Default)]
pub(crate) struct PendingQuotes(Vec<(BotState, String)>);

impl PendingQuotes {
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    pub fn notice(&self) -> Option<String> {
        match self.0.len() {
            0 => None,
            1 => Some("Your quote will appear when you can edit your message again.".into()),
            count => Some(format!(
                "{count} quotes will appear when you can edit your message again."
            )),
        }
    }

    pub fn revalidate(&mut self, mode: BotState) {
        if mode != BotState::Loading {
            self.0.retain(|(source, _)| *source == mode);
        }
    }

    pub fn push(&mut self, text: String, mode: BotState) -> bool {
        if !mode.writable() || QuotedPrompt::quote_body(text.trim_end()).is_none() {
            return false;
        }
        self.0.push((mode, text));
        true
    }

    pub fn take(&mut self, mode: BotState) -> Vec<String> {
        std::mem::take(&mut self.0)
            .into_iter()
            .filter_map(|(source, text)| (source == mode).then_some(text))
            .collect()
    }
}

impl DraftState {
    pub fn editing_message(&self) -> bool {
        self.queue_id().is_none() && !self.goal()
    }

    pub fn deferred_quotes(&mut self, mode: BotState) -> Vec<String> {
        if !self.editing_message() {
            return Vec::new();
        }
        self.pending_quotes.take(mode)
    }
}
