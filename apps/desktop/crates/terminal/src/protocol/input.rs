use super::{MAX_OFFLINE, Message, Outbound, Outbox};
use crate::clipboard::{needs_confirmation, paste_data};

pub(crate) enum Input {
    Keys(String),
    Paste {
        text: String,
        confirmed: bool,
        bracketed: bool,
    },
}

impl From<String> for Input {
    fn from(keys: String) -> Self {
        Self::Keys(keys)
    }
}

impl From<&str> for Input {
    fn from(keys: &str) -> Self {
        Self::Keys(keys.into())
    }
}

impl Input {
    fn len(&self) -> usize {
        match self {
            Self::Keys(text) | Self::Paste { text, .. } => text.len(),
        }
    }

    fn blocked(&self, bracketed: Option<bool>) -> bool {
        match self {
            Self::Keys(_) => false,
            Self::Paste {
                text, confirmed, ..
            } => bracketed.is_none_or(|enabled| !*confirmed && needs_confirmation(text, enabled)),
        }
    }

    pub(super) fn encode(self, mode: &mut Option<bool>) -> Option<String> {
        match self {
            Self::Keys(data) => Some(data),
            Self::Paste {
                text,
                confirmed,
                bracketed,
            } => {
                if !confirmed && needs_confirmation(&text, bracketed) {
                    return None;
                }
                *mode = Some(bracketed);
                Some(paste_data(&text, bracketed))
            }
        }
    }
}

pub(super) struct Pending {
    pub seq: u64,
    pub message: Message,
    pub paste_mode: Option<bool>,
}

pub(crate) struct Attachment {
    pub messages: Vec<Message>,
    pub interrupted: bool,
}

impl Outbox {
    pub(super) fn enqueue(&mut self, input: Input) {
        if self.paste_overflow {
            return;
        }
        let size = input.len();
        if size > 0 && size <= MAX_OFFLINE - self.offline_bytes {
            self.offline_bytes += size;
            self.offline.push_back(input);
        } else if size > 0 && matches!(input, Input::Paste { .. }) {
            self.paste_overflow = true;
        }
    }

    pub(crate) fn discard_input(&mut self) {
        self.paste_overflow = false;
        self.offline.clear();
        self.offline_bytes = 0;
        self.pending.clear();
        self.pending_bytes = 0;
        self.evicted_paste = 0;
        self.claim = None;
    }

    pub(crate) fn interrupt_unsafe(&mut self, bracketed: Option<bool>) -> bool {
        if self.evicted_paste > self.acknowledged {
            self.discard_input();
            return true;
        }
        if let Some(index) = self
            .pending
            .iter()
            .position(|p| p.paste_mode.is_some() && p.paste_mode != bracketed)
        {
            self.pending.truncate(index);
            self.pending_bytes = self.pending.iter().map(|p| p.message.len()).sum();
            self.claim = None;
            self.offline.clear();
            self.offline_bytes = 0;
            return true;
        }
        if let Some(index) = self
            .offline
            .iter()
            .position(|input| input.blocked(bracketed))
        {
            self.offline.truncate(index);
            self.offline_bytes = self.offline.iter().map(Input::len).sum();
            return true;
        }
        false
    }

    pub(crate) fn attach(&mut self, bracketed: Option<bool>) -> Attachment {
        let overflow = std::mem::take(&mut self.paste_overflow);
        let interrupted = self.interrupt_unsafe(bracketed) || overflow;
        let mut messages: Vec<_> = self
            .pending
            .iter()
            .map(|pending| pending.message.clone())
            .collect();
        while let Some(mut input) = self.offline.pop_front() {
            if let (
                Input::Paste {
                    bracketed: mode, ..
                },
                Some(enabled),
            ) = (&mut input, bracketed)
            {
                *mode = enabled;
            }
            messages.extend(self.prepare(Outbound::Input(input), true));
        }
        self.offline_bytes = 0;
        let visibility = if self.hidden {
            Outbound::Hide
        } else {
            Outbound::Resize(self.size)
        };
        messages.extend(self.prepare(visibility, true));
        Attachment {
            messages,
            interrupted,
        }
    }
}

#[cfg(test)]
mod tests;
