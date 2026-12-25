use std::sync::Arc;

use alacritty_terminal::term::TermMode;
use gpui::{Context, KeyDownEvent, Keystroke, Subscription};

use super::{Action, Bindings, KeySet};
use crate::{
    TerminalPane,
    keyboard::{
        Keyboard, Phase, Platform,
        encode::{Pressed, printable_text},
        prefers_text,
    },
};

pub(in crate::keyboard) struct Sequence {
    next: Arc<KeySet>,
    buffered: String,
    held: Pressed,
    watch: Option<Subscription>,
}

impl Sequence {
    fn new(next: Arc<KeySet>) -> Self {
        Self {
            next,
            buffered: String::new(),
            held: Pressed::default(),
            watch: None,
        }
    }

    fn capture(&mut self, event: &KeyDownEvent, mode: TermMode, platform: Platform, caps: bool) {
        let key = &event.keystroke;
        if key.modifiers.platform {
            return;
        }
        let phase = if event.is_held {
            Phase::Repeat
        } else {
            Phase::Press
        };
        let encoded = platform
            .translate(key, mode)
            .and_then(|key| self.held.press(&key, mode, phase, caps));
        if let Some(text) = encoded.as_deref().or_else(|| printable_text(key)) {
            self.buffered.push_str(text);
        }
    }

    pub(in crate::keyboard) fn release(
        &mut self,
        key: &Keystroke,
        mode: TermMode,
        caps: bool,
    ) -> bool {
        if let Some(text) = self.held.release(key, mode, caps) {
            self.buffered.push_str(&text);
            return true;
        }
        false
    }
}

impl Keyboard {
    pub(super) fn advance(
        &mut self,
        bindings: &Bindings,
        event: &KeyDownEvent,
        selected: bool,
        writable: bool,
        mode: TermMode,
        platform: Platform,
    ) -> (Option<String>, Option<Action>) {
        let active = self.sequence.as_ref().map(|s| s.next.as_ref());
        match self
            .tables
            .resolve(bindings, active, event, selected, writable)
            .cloned()
        {
            Some(Action::Sequence(next)) => {
                let sequence = match &mut self.sequence {
                    Some(sequence) => {
                        sequence.next = next;
                        sequence
                    }
                    None => self.sequence.insert(Box::new(Sequence::new(next))),
                };
                if writable {
                    sequence.capture(event, mode, platform, self.modifiers & 64 != 0);
                }
                (None, Some(Action::Ignore))
            }
            Some(Action::EndSequence) => (self.flush_sequence(), Some(Action::Ignore)),
            Some(action)
                if action.forwards() || action.actions().contains(&Action::EndSequence) =>
            {
                (self.flush_sequence(), Some(action))
            }
            None if self.sequence.is_some() => (
                self.flush_sequence(),
                (!prefers_text(event)).then_some(Action::Unbind),
            ),
            action => {
                self.cancel_sequence();
                (None, action)
            }
        }
    }

    pub(crate) fn flush_sequence(&mut self) -> Option<String> {
        let sequence = self.sequence.take()?;
        self.pressed.merge(sequence.held);
        (!sequence.buffered.is_empty()).then_some(sequence.buffered)
    }

    pub(crate) fn cancel_sequence(&mut self) {
        self.sequence = None;
    }
}

impl TerminalPane {
    pub(super) fn watch_sequence(&mut self, cx: &mut Context<Self>) {
        if let Some(sequence) = &mut self.keyboard.sequence
            && sequence.watch.is_none()
        {
            sequence.watch = Some(cx.observe_keystrokes(|pane, event, _, _| {
                if event.action.is_some() {
                    pane.keyboard.cancel_sequence();
                }
            }));
        }
    }
}
