use super::{Mode, Presentation, Sheet, model::permission_answer};
use crate::{
    ChatPane,
    action::SessionApi,
    question::{Request, response},
};
use anyhow::{Context as _, Result, ensure};
use desktop_ui::run_in;
use gpui::{Context, Window};

fn current(request: &Request, pending: Option<&Request>) -> bool {
    pending.is_some_and(|next| request.same_fields(next))
}

async fn verify(api: &SessionApi, request: &Request) -> Result<()> {
    let machine = api
        .client
        .verified_machine()
        .await
        .context("Couldn’t verify the Mac running this chat.")?;
    ensure!(
        Mode::computer(
            Some(&machine.platform),
            api.client.is_remote(),
            cfg!(target_os = "macos")
        ) == Mode::Permissions,
        "Check Computer Use on the Mac running this chat."
    );
    let detail = api
        .detail(None)
        .await
        .context("Couldn’t check the latest Computer Use request.")?;
    ensure!(
        detail.belongs_to(&api.session)
            && detail.session.server_id == machine.id
            && current(request, detail.pending_question.as_ref()),
        "The Computer Use request has changed. Check the latest message."
    );
    Ok(())
}

impl ChatPane {
    pub(super) fn retry_computer_use(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(draft) = &self.question else { return };
        let request = draft.request.clone();
        let Some(flow) = &mut self.setup else { return };
        if !matches!(flow.mode, Presentation::Current(Mode::Permissions))
            || !current(&request, self.transcript.read(cx).pending_question())
        {
            self.sync_active_question(window, cx);
            return;
        }
        let Some(Sheet::Permissions { confirmed }) = flow.sheet.as_ref() else {
            return;
        };
        let Some(answers) = permission_answer(&request, *confirmed) else {
            return;
        };
        let api = self.api.clone();
        let check = request.clone();
        flow.error = None;
        flow.opening = Some(run_in(
            window,
            cx,
            async move { verify(&api, &check).await },
            move |pane, result, window, cx| {
                let Some(flow) = &mut pane.setup else { return };
                flow.opening = None;
                let Some(Sheet::Permissions { confirmed: true }) = flow.sheet.as_ref() else {
                    return;
                };
                if !current(&request, pane.question.as_ref().map(|d| &d.request))
                    || !current(&request, pane.transcript.read(cx).pending_question())
                {
                    pane.sync_active_question(window, cx);
                    return;
                }
                if let Err(error) = result {
                    flow.error = Some(error.to_string());
                    flow.sheet = Some(Sheet::Permissions { confirmed: false });
                    pane.refresh(window, cx);
                    return;
                }
                pane.execute(response(&request, Some(answers), None), window, cx);
            },
        ));
        cx.notify();
    }
}

#[cfg(test)]
mod tests {
    use super::{Request, current};
    use serde_json::json;

    #[test]
    fn retry_requires_the_same_pending_question_and_fields() {
        let request:Request = serde_json::from_value(json!({
            "questionId":"q", "questions":[{"id":"permissions","presentation":"computerUsePermissions"}]
        })).unwrap();
        assert!(current(&request, Some(&request)));
        assert!(!current(&request, None));
        let mut other = request.clone();
        other.question_id = "q2".into();
        assert!(!current(&request, Some(&other)));
        other.question_id = "q".into();
        other.questions[0].presentation = None;
        assert!(!current(&request, Some(&other)));
    }
}
