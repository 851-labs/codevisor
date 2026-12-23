use super::{Outcome, Resolution};
use crate::question::{Answer, Request, Spec, option_title};

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Summary {
    pub title: String,
    pub lines: Vec<Line>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Line {
    pub question: String,
    pub answer: String,
}

impl Summary {
    pub fn new(request: &Request, resolution: &Resolution) -> Self {
        let lines = if resolution.outcome == Outcome::Answered {
            request
                .questions
                .iter()
                .filter_map(|spec| {
                    let entry = resolution.answers.as_ref()?.get(&spec.id)?;
                    let answer = answer_text(spec, entry)?;
                    Some(Line {
                        question: spec.question.clone(),
                        answer,
                    })
                })
                .collect()
        } else {
            Vec::new()
        };
        let title = match resolution.outcome {
            Outcome::Answered => match lines.len() {
                0 => "Answered".into(),
                1 => "Answered 1 question".into(),
                n => format!("Answered {n} questions"),
            },
            Outcome::Cancelled | Outcome::Replied => match request.questions.len() {
                1 => "Question dismissed".into(),
                _ => "Questions dismissed".into(),
            },
            Outcome::AutoResolved => "No answer · the agent moved on".into(),
        };
        Self { title, lines }
    }
}

pub(super) fn answer_text(spec: &Spec, entry: &Answer) -> Option<String> {
    let note = entry.note.as_deref().unwrap_or_default().trim();
    if spec.is_secret {
        return (!note.is_empty() || entry.answers.iter().any(|s| !s.trim().is_empty()))
            .then(|| "••••••".into());
    }
    let mut choices = Vec::new();
    let mut notes = Vec::new();
    for value in &entry.answers {
        let text = match leading_option(spec, value) {
            Some((label, rest)) => {
                choices.push(label);
                rest.trim_start_matches(|c: char| c.is_whitespace() || ".,;:—–-".contains(c))
            }
            None => value,
        };
        if !text.trim().is_empty() {
            notes.push(text.trim());
        }
    }
    if !note.is_empty() {
        notes.push(note);
    }
    let labels = choices.join(", ");
    if !labels.is_empty() {
        notes.insert(0, &labels);
    }
    (!notes.is_empty()).then(|| notes.join("\n"))
}

fn leading_option<'a>(spec: &Spec, value: &'a str) -> Option<(String, &'a str)> {
    let mut best = None;
    for option in &spec.options {
        let (title, _) = option_title(&option.label);
        for candidate in [option.label.as_str(), &title] {
            if candidate.is_empty() {
                continue;
            }
            let Some(rest) = value.strip_prefix(candidate) else {
                continue;
            };
            let longer = best
                .as_ref()
                .is_none_or(|(_, previous): &(String, &str)| rest.len() < previous.len());
            if longer && at_boundary(rest) {
                best = Some((title.clone(), rest));
            }
        }
    }
    best
}

fn at_boundary(rest: &str) -> bool {
    let mut chars = rest.chars();
    let Some(first) = chars.next() else {
        return true;
    };
    first.is_whitespace()
        || (".,;:".contains(first) && chars.next().is_none_or(char::is_whitespace))
}
