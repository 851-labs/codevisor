use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

const EXIT_PLAN: &str = "exit_plan_mode";
const IMPLEMENT: &str = "Implement plan";
const REFINE: &str = "Keep planning";

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Request {
    pub question_id: String,
    #[serde(default)]
    pub message: String,
    pub questions: Vec<Spec>,
    #[serde(skip)]
    pub approval: bool,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct Spec {
    pub id: String,
    pub question: String,
    pub options: Vec<OptionRow>,
    pub multi_select: bool,
    pub allows_other: bool,
    pub is_secret: bool,
    pub back_option_label: Option<String>,
    pub presentation: Option<String>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub(crate) struct OptionRow {
    pub label: String,
    #[serde(default)]
    pub description: String,
}

impl Request {
    pub fn plan() -> Self {
        Self {
            question_id: "codex-plan-approval".into(),
            message: String::new(),
            questions: vec![Spec {
                id: EXIT_PLAN.into(),
                question: "Ready to implement this plan?".into(),
                options: vec![
                    OptionRow {
                        label: IMPLEMENT.into(),
                        description: "Start building".into(),
                    },
                    OptionRow {
                        label: REFINE.into(),
                        description: "Keep refining in plan mode".into(),
                    },
                ],
                ..Default::default()
            }],
            approval: true,
        }
    }

    pub fn in_turn(&self) -> bool {
        self.questions.iter().all(|s| s.id != EXIT_PLAN)
    }
}

impl Spec {
    pub fn count(&self) -> usize {
        self.options.len() + usize::from(self.allows_other)
    }
    pub fn label(&self, index: usize) -> &str {
        let Some(row) = self.options.get(index) else {
            return "Other";
        };
        match (self.id.as_str(), row.label.as_str()) {
            (EXIT_PLAN, IMPLEMENT) => "Implement Plan",
            (EXIT_PLAN, REFINE) => "Request Changes",
            (_, label) => label,
        }
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub(crate) struct Answer {
    answers: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    note: Option<String>,
}

pub(crate) type Answers = BTreeMap<String, Answer>;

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
        }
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
        }
    }
    pub fn choose(&mut self, index: usize, toggle: bool) -> bool {
        if index >= self.current().count() {
            return false;
        }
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
        if !response.other(spec) && !response.feedback(spec) {
            response.text.clear();
        }
        !spec.multi_select && !remove && !response.other(spec) && !self.last()
    }
    pub fn answers(&self) -> Option<Answers> {
        let mut answers = BTreeMap::new();
        for (spec, response) in self.request.questions.iter().zip(&self.responses) {
            if response.other(spec) && response.text.trim().is_empty() {
                return None;
            }
            if let Some(answer) = response.answer(spec) {
                answers.insert(spec.id.clone(), answer);
            }
        }
        (!answers.is_empty()).then_some(answers)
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
