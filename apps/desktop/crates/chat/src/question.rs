use crate::{action::Action, config::Pick};
use desktop_transcript::question::{Answer, EXIT_PLAN, IMPLEMENT, REFINE, Spec};
pub(crate) use desktop_transcript::question::{Answers, Request, option_title};
use std::collections::{BTreeMap, BTreeSet};

pub(crate) fn response(
    request: &Request,
    answers: Option<Answers>,
    plan: Option<(bool, Pick)>,
) -> Action {
    let exit = if answers.as_ref().is_some_and(implement) {
        plan.and_then(|(on, pick)| on.then_some(pick))
    } else {
        None
    };
    if request.approval {
        Action::Plan {
            exit,
            follow_up: answers.as_ref().and_then(plan_prompt),
        }
    } else {
        Action::Answer {
            id: request.question_id.clone(),
            answers,
            exit,
        }
    }
}

#[derive(Default)]
struct Response {
    selected: BTreeSet<usize>,
    text: String,
}

impl Response {
    fn other(&self, spec: &Spec) -> bool {
        spec.allows_other && self.selected.contains(&spec.options.len())
    }
    fn feedback(&self, spec: &Spec) -> bool {
        spec.id == EXIT_PLAN
            && self
                .selected
                .iter()
                .any(|&i| spec.options.get(i).is_some_and(|o| o.label == REFINE))
    }
    fn answer(&self, spec: &Spec) -> Option<Answer> {
        let mut answers: Vec<_> = self
            .selected
            .iter()
            .filter_map(|i| spec.options.get(*i).map(|o| o.label.clone()))
            .collect();
        let typed = self.text.trim();
        if answers.is_empty() && typed.is_empty() {
            return None;
        }
        let note = if self.other(spec) {
            answers.push(typed.to_owned());
            None
        } else {
            (!typed.is_empty()).then(|| typed.to_owned())
        };
        Some(Answer { answers, note })
    }
}

pub(crate) struct Draft {
    pub request: Request,
    pub page: usize,
    pub highlight: usize,
    pub info: Option<usize>,
    responses: Vec<Response>,
}

impl Draft {
    pub fn new(request: Request) -> Self {
        let responses = request
            .questions
            .iter()
            .map(|_| Response::default())
            .collect();
        Self {
            request,
            responses,
            page: 0,
            highlight: 0,
            info: None,
        }
    }
    pub fn sync(current: &mut Option<Self>, request: Option<Request>) -> bool {
        match (current.as_mut(), request) {
            (None, None) => false,
            (Some(draft), Some(next))
                if draft.request.question_id == next.question_id
                    && next.questions.starts_with(&draft.request.questions)
                    && draft.request.setup() == next.setup()
                    && (next.setup().is_none() || draft.request.same_fields(&next))
                    && draft.request.inline() == next.inline()
                    && draft.request.approval == next.approval =>
            {
                draft
                    .responses
                    .resize_with(next.questions.len(), Response::default);
                draft.request = next;
                false
            }
            (_, next) => {
                *current = next.map(Self::new);
                true
            }
        }
    }

    pub fn resumable(&self) -> bool {
        self.request.inline()
            && !self.request.approval
            && !self.request.question_id.trim().is_empty()
            && self.request.questions.iter().all(|spec| {
                !spec.is_secret
                    && !spec.is_approval
                    && spec.presentation.is_none()
                    && spec.plugin_setup.is_none()
            })
            && (self.page != 0
                || self
                    .responses
                    .iter()
                    .any(|response| !response.selected.is_empty() || !response.text.is_empty()))
    }

    pub fn current(&self) -> &Spec {
        &self.request.questions[self.page]
    }
    pub fn last(&self) -> bool {
        self.page + 1 == self.request.questions.len()
    }
    pub fn other(&self) -> bool {
        self.responses[self.page].other(self.current())
    }
    pub fn feedback(&self) -> bool {
        self.responses[self.page].feedback(self.current())
    }
    pub fn text(&self) -> &str {
        &self.responses[self.page].text
    }
    pub fn set_text(&mut self, text: String) {
        self.responses[self.page].text = text;
    }
    pub fn selected(&self, index: usize) -> bool {
        self.responses[self.page].selected.contains(&index)
    }
    pub fn navigate(&mut self, next: bool) {
        let page = if next {
            (self.page + 1).min(self.responses.len() - 1)
        } else {
            self.page.saturating_sub(1)
        };
        if self.page != page {
            self.page = page;
            self.highlight = 0;
            self.info = None;
        }
    }
    pub fn choose(&mut self, index: usize, toggle: bool) -> bool {
        if index >= self.current().count() {
            return false;
        }
        self.info = None;
        self.highlight = index;
        let spec = &self.request.questions[self.page];
        let response = &mut self.responses[self.page];
        let remove = toggle && response.selected.contains(&index);
        if !spec.multi_select {
            response.selected.clear();
        }
        if remove {
            response.selected.remove(&index);
        } else {
            response.selected.insert(index);
        }
        if spec.allows_other && !response.other(spec) {
            response.text.clear();
        }
        !spec.multi_select && !remove && !response.other(spec) && !self.last()
    }
    pub fn should_advance(&self, picked_page: usize, focused: bool) -> bool {
        focused && self.page == picked_page && !self.last()
    }

    pub fn accepts_text(&self) -> bool {
        self.other() || self.feedback()
    }

    pub fn type_answer(&mut self, text: &str) -> bool {
        let spec = self.current();
        if !self.accepts_text() {
            if !spec.allows_other || (!spec.is_secret && !spec.options.is_empty()) {
                return false;
            }
            self.choose(spec.options.len(), false);
        }
        self.responses[self.page].text.push_str(text);
        true
    }

    pub fn submittable(&self) -> bool {
        let mut any = false;
        for (spec, response) in self.request.questions.iter().zip(&self.responses) {
            let typed = !response.text.trim().is_empty();
            if response.other(spec) && !typed {
                return false;
            }
            any |= typed || !response.selected.is_empty();
        }
        any
    }

    pub fn answers(&self) -> Option<Answers> {
        if !self.submittable() {
            return None;
        }
        let mut answers = BTreeMap::new();
        for (spec, response) in self.request.questions.iter().zip(&self.responses) {
            if let Some(answer) = response.answer(spec) {
                answers.insert(spec.id.clone(), answer);
            }
        }
        Some(answers)
    }
    pub fn back_answer(&self) -> Option<Answers> {
        let spec = self.current();
        Some(BTreeMap::from([(
            spec.id.clone(),
            Answer {
                answers: vec![spec.back_option_label.clone()?],
                note: None,
            },
        )]))
    }
}

pub(crate) fn implement(answers: &Answers) -> bool {
    answers
        .get(EXIT_PLAN)
        .and_then(|a| a.answers.first())
        .is_some_and(|label| label == IMPLEMENT)
}

pub(crate) fn plan_prompt(answers: &Answers) -> Option<String> {
    let note = answers.get(EXIT_PLAN)?.note.as_deref().unwrap_or_default();
    match (implement(answers), note) {
        (true, "") => Some("Implement the plan.".into()),
        (true, note) => Some(format!("Implement the plan.\n\n{note}")),
        (false, "") => None,
        (false, note) => Some(note.to_owned()),
    }
}
