use crate::{
    Attachment, TranscriptPane,
    accounts::Target,
    api::Item,
    model::{History, Turn},
    rows::Kind,
};
use desktop_ui::{column, icon, muted, row};
use gpui::{AnyElement, Context, FontWeight, div, prelude::*, px};
use gpui_component::{
    ActiveTheme,
    button::{Button, ButtonVariants},
};
use gpui_kit_assets::IconName;
use std::sync::Arc;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RetryTurn {
    pub assistant_id: String,
    pub message_id: String,
    pub text: String,
    pub attachments: Vec<Attachment>,
}

impl TranscriptPane {
    pub fn retry_assistant_id(
        &self,
        last_assistant: Option<&str>,
        next_sequence: u64,
    ) -> Option<&str> {
        self.retry_history()?.retry_assistant_id(
            last_assistant,
            next_sequence,
            self.client.is_runner(),
        )
    }

    pub fn set_retry_enabled(&mut self, enabled: bool, cx: &mut Context<Self>) {
        let enabled = enabled && self.host.is_some();
        if self.retry_enabled != enabled {
            self.retry_enabled = enabled;
            self.remeasure_error();
            cx.notify();
        }
    }

    pub(crate) fn remeasure_error(&self) {
        if let Some(index) = self
            .rows
            .iter()
            .rposition(|line| line.message().is_some_and(|row| row.kind == Kind::Error))
        {
            self.list.remeasure_items(index..index + 1);
        }
    }

    pub(crate) fn turn_error(&self, turn: &Arc<Turn>, cx: &mut Context<Self>) -> AnyElement {
        let item = &turn.item;
        if item.stop_kind.as_deref() == Some("usageLimit")
            && !self.client.is_runner()
            && self.subagent.is_none()
        {
            return self.usage_limit(turn, cx);
        }
        let detail = item.stop_detail.clone().unwrap_or_default();
        let account = self.turn_account_target(turn);
        if let Some(target @ Target::SignIn(_)) = account {
            return self.sign_in_notice(detail, target, cx).into_any_element();
        }
        let title = match item.stop_kind.as_deref() {
            Some("usageLimit") => "Usage limit reached",
            Some("authRequired") => "Sign in required",
            Some("forbidden") => "The agent refused the request",
            Some("interrupted") => "Agent interrupted",
            Some("pausedForUpdate") => "Paused for update",
            _ => "Agent stopped with an error",
        };
        let heading = row()
            .gap(px(5.))
            .font_weight(FontWeight::SEMIBOLD)
            .child(icon(IconName::TriangleAlert, 14.).text_color(cx.theme().danger))
            .child(div().min_w_0().child(title));
        let retry = self.retry_button(turn, cx);
        let actions = (retry.is_some() || account.is_some()).then(|| {
            row()
                .gap(px(8.))
                .w_full()
                .children(retry.map(|button| div().flex_1().child(button)))
                .children(
                    account.map(|target| div().flex_1().child(self.account_button(target, cx))),
                )
        });
        self.surface(520., 12., cx)
            .gap(px(12.))
            .child(column().gap(px(2.)).child(heading).child(muted(detail, cx)))
            .children(actions)
            .into_any_element()
    }

    fn retry_button(&self, turn: &Arc<Turn>, cx: &mut Context<Self>) -> Option<Button> {
        let prompt = self.retry_prompt(turn)?.clone();
        let turn = turn.clone();
        let primary = turn.item.stop_kind.as_deref() != Some("forbidden");
        Some(
            Button::new("retry-turn")
                .label("Retry")
                .w_full()
                .when(primary, |button| button.primary())
                .on_click(cx.listener(move |pane, _, _, cx| {
                    cx.stop_propagation();
                    let Some(current) = pane.retry_prompt(&turn) else {
                        return;
                    };
                    if !Arc::ptr_eq(&prompt, current) {
                        return;
                    }
                    let Some(event) = RetryTurn::from_prompt(&turn.item, &current.item) else {
                        return;
                    };
                    pane.set_retry_enabled(false, cx);
                    cx.emit(event);
                })),
        )
    }

    fn retry_prompt(&self, turn: &Arc<Turn>) -> Option<&Arc<Turn>> {
        if !self.retry_enabled {
            return None;
        }
        self.retry_history()?
            .retry_prompt(turn, self.client.is_runner())
    }

    fn retry_history(&self) -> Option<&History> {
        (self.interactive() && self.connection.is_none()).then_some(&self.history)
    }
}

impl History {
    fn retry_assistant_id(
        &self,
        last_assistant: Option<&str>,
        next_sequence: u64,
        runner: bool,
    ) -> Option<&str> {
        let tail = self.turns.last()?;
        let turn = match last_assistant {
            Some(id) if tail.item.id == id => tail,
            None if tail.is_marker()
                && tail.item.sequence.checked_add(1) == Some(next_sequence) =>
            {
                self.turns.iter().rfind(|turn| !turn.is_marker())?
            }
            _ => return None,
        };
        self.retry_prompt(turn, runner)?;
        Some(&turn.item.id)
    }

    fn retry_prompt(&self, turn: &Arc<Turn>, runner: bool) -> Option<&Arc<Turn>> {
        let mut turns = self.turns.iter().rev().filter(|turn| !turn.is_marker());
        let last = turns.next()?;
        if !Arc::ptr_eq(last, turn) || !last.item.retryable_failure() {
            return None;
        }
        if self.retry_blocked
            || self
                .recovery
                .matches_error(last.item.stop_detail.as_deref())
            || self.questions.current().is_some()
            || self.setups.iter().any(|setup| setup.running())
            || self.turns.iter().any(|t| t.item.is_generating)
        {
            return None;
        }
        let prompt = loop {
            let previous = turns.next()?;
            if previous.item.role == "user" {
                break previous;
            }
            if !previous.item.retryable_failure() {
                return None;
            }
        };
        let user = &prompt.item;
        if user.session_id.is_empty()
            || !user.session_id.eq_ignore_ascii_case(&last.item.session_id)
            || user.sequence >= last.item.sequence
            || (runner && !user.attachments.is_empty())
            || !user.resendable()
        {
            return None;
        }
        Some(prompt)
    }
}

impl Item {
    fn retryable_failure(&self) -> bool {
        self.role == "assistant"
            && self.origin.is_none()
            && self.compaction.is_none()
            && !self.id.trim().is_empty()
            && !self.is_generating
            && self
                .stop_detail
                .as_deref()
                .map_or(self.retryable, |detail| !detail.trim().is_empty())
            && matches!(
                self.stop_kind.as_deref(),
                None | Some("harnessFailed" | "forbidden")
            )
            && matches!(
                self.stop_reason.as_deref(),
                None | Some("failed" | "end_turn")
            )
    }

    fn resendable(&self) -> bool {
        self.role == "user"
            && !self.id.trim().is_empty()
            && self.origin.is_none()
            && self.attribution.is_none()
            && self.sent_by_agent_id.is_none()
            && self.sent_by_agent_machine_id.is_none()
            && self
                .message_id
                .as_deref()
                .is_some_and(|id| !id.trim().is_empty())
            && (!self.text.trim().is_empty() || !self.attachments.is_empty())
            && self
                .text_resource
                .as_ref()
                .is_none_or(|resource| resource.contains_text(self))
            && self.attachments.iter().all(|file| {
                crate::media::valid_id(&file.file_id)
                    && !file.file_id.trim().is_empty()
                    && matches!(file.kind.as_str(), "image" | "file")
            })
    }
}

impl RetryTurn {
    fn from_prompt(assistant: &Item, prompt: &Item) -> Option<Self> {
        Some(Self {
            assistant_id: assistant.id.clone(),
            message_id: prompt.message_id.clone()?,
            text: prompt.text.clone(),
            attachments: prompt.attachments.clone(),
        })
    }
}

#[cfg(test)]
mod tests;
