use crate::{
    ChatPane,
    action::{Action, Effect},
    question::{Answers, Draft, Request},
    submission::Busy,
};
use gpui::{Context, Window};
use std::time::Duration;

const UNCONFIRMED: &str = "The runner hasn’t confirmed your response. You can submit it again.";

fn still_pending(request: &Request, pending: Option<&Request>) -> bool {
    pending.is_some_and(|current| current.same_fields(request))
}

pub(crate) fn runner_answer_receipt(
    request: &Request,
    busy: &mut Option<Busy>,
    result: anyhow::Result<Effect>,
) -> anyhow::Result<Effect> {
    let result = result.and_then(|effect| {
        anyhow::ensure!(
            matches!(&effect, Effect::AnswerQueued(id) if id == &request.question_id),
            "Couldn’t verify that the runner queued this response."
        );
        Ok(effect)
    });
    *busy = result.is_ok().then_some(Busy::Answer);
    result
}

pub(super) fn response(
    request: &Request,
    pending: Option<&Request>,
    answers: Option<Answers>,
) -> Option<Action> {
    if request.approval || request.question_id.trim().is_empty() || pending != Some(request) {
        return None;
    }
    Some(crate::question::response(request, answers, None))
}

pub(super) fn sync(
    draft: &mut Option<Draft>,
    pending: Option<Request>,
    busy: &mut Option<Busy>,
    error: &mut Option<String>,
) -> bool {
    if !draft
        .as_ref()
        .is_some_and(|draft| still_pending(&draft.request, pending.as_ref()))
    {
        if *busy == Some(Busy::Answer) {
            *busy = None;
        }
        if error.as_deref() == Some(UNCONFIRMED) {
            *error = None;
        }
    }
    Draft::sync(draft, pending)
}

fn allow_retry(
    request: &Request,
    pending: Option<&Request>,
    busy: &mut Option<Busy>,
    error: &mut Option<String>,
) -> bool {
    if *busy != Some(Busy::Answer) || !still_pending(request, pending) {
        return false;
    }
    *busy = None;
    *error = Some(UNCONFIRMED.into());
    true
}

impl ChatPane {
    pub(crate) fn awaiting_answer(&self, request: &Request) -> bool {
        self.busy == Some(Busy::Answer)
            && still_pending(request, self.question.as_ref().map(|draft| &draft.request))
    }

    pub(crate) fn wait_for_runner_answer(
        &mut self,
        request: Request,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let task = cx.spawn_in(window, async move |weak, cx| {
            cx.background_executor().timer(Duration::from_secs(3)).await;
            let _ = weak.update_in(cx, |this, window, cx| {
                if this.awaiting_answer(&request)
                    && allow_retry(
                        &request,
                        this.transcript.read(cx).pending_question(),
                        &mut this.busy,
                        &mut this.error,
                    )
                {
                    this.invalidate_question(false, cx);
                    this.refresh(window, cx);
                    cx.notify();
                }
            });
        });
        self.track_action(task, cx);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn approval() -> Request {
        serde_json::from_value(json!({
            "questionId":"command", "message":"Run the command?",
            "questions":[{"id":"approval","isApproval":true,"options":[
                {"label":"Allow"}, {"label":"Allow for session"}, {"label":"Deny"}
            ]}]
        }))
        .unwrap()
    }

    #[test]
    fn a_queued_approval_keeps_the_decision_until_the_runner_resolves_it() {
        let request = approval();
        let mut draft = Some(Draft::new(request.clone()));
        draft.as_mut().unwrap().choose(2, false);
        let mut busy = Some(Busy::Answer);
        let mut error = None;
        let receipt = crate::session::Runner::answer("command".into(), json!({"queued":true}));
        assert!(runner_answer_receipt(&request, &mut busy, receipt).is_ok());
        assert!(!sync(
            &mut draft,
            Some(request.clone()),
            &mut busy,
            &mut error
        ));
        assert!(busy == Some(Busy::Answer));
        assert!(allow_retry(&request, Some(&request), &mut busy, &mut error));
        assert!(busy.is_none());
        assert!(error.is_some());
        let current = draft.as_ref().unwrap();
        let retry = response(&current.request, Some(&request), current.answers());
        assert!(
            matches!(retry, Some(Action::Answer { id, answers: Some(answers), exit: None })
            if id == "command" && answers["approval"].answers == ["Deny"])
        );
        assert!(sync(&mut draft, None, &mut busy, &mut error));
        assert!(draft.is_none());
        assert!(error.is_none());
    }

    #[test]
    fn a_late_answer_cannot_unlock_replacement_fields_under_the_same_id() {
        let first = approval();
        let mut next = first.clone();
        next.questions[0].options.truncate(2);
        let mut draft = Some(Draft::new(first.clone()));
        let mut busy = Some(Busy::Answer);
        let mut error = None;
        assert!(sync(&mut draft, Some(next.clone()), &mut busy, &mut error));
        assert!(busy.is_none());
        busy = Some(Busy::Answer);
        assert!(!allow_retry(&first, Some(&next), &mut busy, &mut error));
        assert!(busy == Some(Busy::Answer));
        assert!(error.is_none());
        assert!(response(&first, Some(&next), None).is_none());
        assert!(matches!(
            response(&next, Some(&next), None),
            Some(Action::Answer {
                answers: None,
                exit: None,
                ..
            })
        ));
    }

    #[test]
    fn only_a_live_plan_question_can_be_answered_and_it_never_switches_modes() {
        let plan = Request::plan();
        assert!(response(&plan, Some(&plan), None).is_none());
        let pending: Request = serde_json::from_value(json!({
            "questionId":"turn", "questions":[{"id":"exit_plan_mode","options":[{"label":"Implement plan"}]}]
        })).unwrap();
        let mut draft = Draft::new(pending.clone());
        draft.choose(0, false);
        assert!(response(&pending, None, draft.answers()).is_none());
        let reply = response(&pending, Some(&pending), draft.answers());
        assert!(
            matches!(reply, Some(Action::Answer { id, answers: Some(answers), exit: None })
            if id == "turn" && crate::question::implement(&answers))
        );
    }

    #[test]
    fn a_runner_cannot_complete_a_question_with_a_direct_or_mismatched_receipt() {
        for receipt in [
            Effect::Answered(None),
            Effect::AnswerQueued("different".into()),
        ] {
            let mut busy = Some(Busy::Answer);
            assert!(runner_answer_receipt(&approval(), &mut busy, Ok(receipt)).is_err());
            assert!(busy.is_none());
        }
    }

    #[test]
    fn a_forbidden_response_keeps_the_answer_and_does_not_start_a_retry() {
        let request: Request = serde_json::from_value(json!({
            "questionId":"input", "questions":[{"id":"value","allowsOther":true}]
        }))
        .unwrap();
        let mut draft = Some(Draft::new(request.clone()));
        assert!(draft.as_mut().unwrap().type_answer("keep this"));
        let mut busy = Some(Busy::Answer);
        let denied = desktop_core::ServerError {
            status: reqwest::StatusCode::FORBIDDEN,
            message: "Access denied".into(),
        };
        let result = runner_answer_receipt(&request, &mut busy, Err(denied.into()));
        let failure = result.err().unwrap();
        assert_eq!(
            failure
                .downcast_ref::<desktop_core::ServerError>()
                .unwrap()
                .status,
            reqwest::StatusCode::FORBIDDEN
        );
        assert!(busy.is_none());
        let mut error = Some(failure.to_string());
        assert!(!sync(
            &mut draft,
            Some(request.clone()),
            &mut busy,
            &mut error
        ));
        assert!(!allow_retry(
            &request,
            Some(&request),
            &mut busy,
            &mut error
        ));
        assert_eq!(error, Some(failure.to_string()));
        assert_eq!(draft.unwrap().text(), "keep this");
    }
}
