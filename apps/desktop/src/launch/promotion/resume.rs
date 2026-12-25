use super::{Launcher, State, Target};
use crate::launch::Identity;
use desktop_chat::composer;
use desktop_core::navigation::{Pane, Session};
use gpui::{Context, Window};

#[derive(PartialEq, Eq)]
pub(in crate::launch) struct Activity {
    message: String,
    state: String,
    changed_at: Option<String>,
    attention: Option<u64>,
    agent: Option<String>,
}

impl Activity {
    fn new(session: &Session, ids: &Identity) -> Self {
        Self {
            message: ids.message().to_owned(),
            state: session.sidebar_state.clone(),
            changed_at: session.sidebar_state_changed_at.clone(),
            attention: session.latest_attention_sequence,
            agent: session.agent_session_id.clone(),
        }
    }
}

impl Launcher {
    pub(crate) fn check_prepared(
        &mut self,
        pane: &Pane,
        session: &Session,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.sending.is_some()
            || self.attachments.staging()
            || !self.draft.identity.created()
            || !self
                .pending_session()
                .is_some_and(|id| id.eq_ignore_ascii_case(&session.id))
        {
            return;
        }
        let Target::Pane(tab) = &self.draft.target else {
            return;
        };
        let activity = Activity::new(session, &self.draft.identity);
        if self.last_check.as_ref() == Some(&activity) {
            return;
        }
        self.last_check = Some(activity);
        let tab = tab.clone();
        let client = self.client.clone();
        let machine = self.draft.machine.clone();
        let ids = self.draft.identity.clone();
        let expected = ids.clone();
        let goal = self
            .draft
            .goal
            .then(|| composer::prompt(self.editor.read(cx)));
        let pane = pane.clone();
        if let Some(next) = self.following.as_mut() {
            next.authorized = false;
        }
        self.sending =
            Some(desktop_ui::run_in(
                window,
                cx,
                async move {
                    client.verify_connection().await?;
                    tab.bound(&client, &machine, &ids).await?;
                    tab.check_session(&client, &machine, &ids, goal.as_deref())
                        .await
                },
                move |this, result, window, cx| {
                    this.stop_sending();
                    if this.draft.identity != expected {
                        return;
                    }
                    match result {
                        Ok(State::Available) => {}
                        Ok(State::Started) => {
                            this.open_existing(cx);
                        }
                        Ok(State::Received) => {
                            let follow_up = if this.draft.goal {
                                match this.draft.identity.goal_files(&this.draft.files) {
                                    Ok(files) => files,
                                    Err(error) => {
                                        this.send_error = Some(error.to_string());
                                        return;
                                    }
                                }
                            } else {
                                None
                            };
                            this.sent(pane, follow_up, this.client.connection_id(), window, cx);
                        }
                        Err(_) => this.send_error = Some(
                            "Couldn’t check this chat. Retry to verify delivery before sending."
                                .into(),
                        ),
                    }
                },
            ));
        cx.notify();
    }
}
