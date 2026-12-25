use super::{BotState, ChatPane, session::Detail};
use gpui::App;
use std::time::Instant;

impl Detail {
    fn idle(&self) -> bool {
        !self.running()
            && !self.waiting_for_user()
            && self.prompt_queue.is_empty()
            && self.auto_resume.is_none()
            && !self
                .goal
                .as_ref()
                .is_some_and(|goal| goal.status == "active")
    }
}

impl ChatPane {
    pub fn has_unsent_work(&self, cx: &App) -> bool {
        let outbox = self.outbox.read(cx);
        self.busy.is_some()
            || !self.draft.is_idle()
            || !self.files.is_empty()
            || self.editor.read(cx).text().chars().next().is_some()
            || !outbox.entries.is_empty()
            || outbox.steer_task.is_some()
    }

    pub fn idle_since(&self, cx: &App) -> Option<Instant> {
        let hidden = self.previews.hidden_since?;
        if self.has_unsent_work(cx)
            || self.question.is_some()
            || self.plugin.is_some()
            || !self.plugin_tabs.is_empty()
            || self.setup.is_some()
            || self.advance.is_some()
            || self.confirming_clear
            || self.menu.visible()
            || self.menu.picker.is_some()
            || self.pending_model.is_some()
            || self.fallback.pending()
            || self.error.is_some()
            || self.load_error.is_some()
            || self.refresh_task.is_some()
            || self.reload.is_some()
            || self.recall_task.is_some()
            || self.bot == BotState::Loading
            || !self.detail.as_ref()?.idle()
        {
            return None;
        }
        self.transcript.read(cx).can_release().then_some(hidden)
    }
}

#[cfg(test)]
mod tests {
    use crate::session::Detail;
    use serde_json::{Value, json};

    fn detail(extra: Value) -> Detail {
        let mut page =
            json!({"session":{"id":"a","sidebarState":"idle"},"promptQueue":[],"eventCursor":2});
        page.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        serde_json::from_value(page).unwrap()
    }

    #[test]
    fn quiet_and_completed_goals_can_be_reloaded() {
        assert!(detail(json!({})).idle());
        assert!(detail(json!({"goal":{"status":"completed","objective":"finish"}})).idle());
    }

    #[test]
    fn running_turns_active_goals_and_questions_stay_loaded() {
        for state in ["inProgress", "waitingForUser"] {
            assert!(!detail(json!({"session":{"id":"a","sidebarState":state}})).idle());
        }
        for value in [
            json!({"pendingPlanApproval":true}),
            json!({"session":{"id":"a","pendingPlanApproval":true}}),
            json!({"goal":{"status":"active","objective":"finish"}}),
            json!({"autoResume":{"state":"scheduled"}}),
            json!({"promptQueue":[{"id":"queued","text":"finish"}]}),
            json!({"items":[{"id":"b","role":"assistant","isGenerating":true}]}),
        ] {
            assert!(!detail(value).idle());
        }
    }
}
