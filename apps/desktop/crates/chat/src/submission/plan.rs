use anyhow::{Context as _, Result, ensure};
use gpui::{App, Context, Window};

use crate::{
    BotState, ChatPane,
    action::{PlanApproval, Prompt},
    config::{Configuration, Pick},
    question::{Draft, Request, implement, plan_prompt},
    session::Detail,
};

#[cfg(test)]
mod tests;

const REFRESH: &str = "Check the latest plan before responding.";
const MODE_UNAVAILABLE: &str =
    "Couldn’t determine how to leave plan mode. Check the mode and try again.";

enum Response {
    Dismiss(PlanApproval),
    Send(Prompt),
}

impl ChatPane {
    pub(super) fn submit_plan(
        &mut self,
        exit: Option<Pick>,
        follow_up: Option<String>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Option<PlanApproval> {
        match self.plan_response(exit, follow_up, cx) {
            Ok(Response::Dismiss(approval)) => return Some(approval),
            Ok(Response::Send(prompt)) => {
                let id = prompt.message_id.clone();
                let queued = self.outbox.update(cx, |outbox, cx| {
                    outbox.push(prompt, Vec::new(), cx);
                    outbox.entries.messages().any(|message| message.id == id)
                });
                if !queued {
                    self.error = Some("Couldn’t queue the plan response. Try again.".into());
                    cx.notify();
                    return None;
                }
                self.error = None;
                if let Some(detail) = &self.detail {
                    self.transcript.update(cx, |pane, cx| {
                        pane.sync_question(detail.event_cursor, None, cx)
                    });
                }
                self.sync_active_question(window, cx);
            }
            Err(error) => {
                self.error = Some(error.to_string());
                self.refresh(window, cx);
            }
        }
        cx.notify();
        None
    }

    fn plan_response(
        &self,
        exit: Option<Pick>,
        follow_up: Option<String>,
        cx: &App,
    ) -> Result<Response> {
        let detail = self.detail.as_ref().context(REFRESH)?;
        let draft = self.question.as_ref().context(REFRESH)?;
        let outbox = self.outbox.read(cx);
        ensure!(
            self.bot == BotState::Ordinary
                && !self.api.client.is_runner()
                && outbox.active()
                && outbox.reads.current(detail.read, detail.event_cursor)
                && self.transcript.read(cx).pending_question() == Some(&draft.request),
            REFRESH
        );
        let messages = outbox.entries.messages().map(|message| message.id);
        let approval = PlanApproval::current(&self.api.session, detail, messages)?;
        Response::prepare(
            approval,
            draft,
            detail,
            &self.configuration,
            exit,
            follow_up,
        )
    }
}

impl Response {
    fn prepare(
        approval: PlanApproval,
        draft: &Draft,
        detail: &Detail,
        configuration: &Configuration,
        exit: Option<Pick>,
        follow_up: Option<String>,
    ) -> Result<Self> {
        ensure!(draft.request == Request::plan(), REFRESH);
        let Some(text) = follow_up else {
            ensure!(exit.is_none(), REFRESH);
            return Ok(Self::Dismiss(approval));
        };
        let answers = draft.answers().context(REFRESH)?;
        ensure!(plan_prompt(&answers).as_ref() == Some(&text), REFRESH);
        let exit = if implement(&answers) {
            implementation_exit(configuration, detail, exit)?
        } else {
            ensure!(exit.is_none(), REFRESH);
            None
        };
        Ok(Self::Send(approval.prompt(text, exit)))
    }
}

fn implementation_exit(
    configuration: &Configuration,
    detail: &Detail,
    exit: Option<Pick>,
) -> Result<Option<(String, Pick)>> {
    if let Some(target) = exit {
        let from = match &target {
            Pick::Mode(_) => configuration.modes.as_ref().map(|m| &m.current_mode_id),
            Pick::Config { id, .. } => configuration
                .options
                .iter()
                .find(|s| s.mode() && s.id == *id)
                .map(|s| &s.current_value),
        };
        return Ok(Some((from.context(MODE_UNAVAILABLE)?.clone(), target)));
    }

    let (on, next) = configuration.plan().context(MODE_UNAVAILABLE)?;
    ensure!(!on, MODE_UNAVAILABLE);
    if detail.current_mode().is_some() {
        return Ok(None);
    }
    let Pick::Mode(plan) = next else {
        return Ok(None);
    };
    let mut modes = configuration.modes.clone().context(MODE_UNAVAILABLE)?;
    modes.current_mode_id.clone_from(&plan);
    let planning = Configuration {
        modes: Some(modes),
        ..Default::default()
    };
    let Some((true, target)) = planning.plan() else {
        anyhow::bail!(MODE_UNAVAILABLE);
    };
    Ok(Some((plan, target)))
}
