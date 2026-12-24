use super::{Interaction, Outcome, PluginRecord, PluginState, Resolution};
use crate::{
    model::History,
    question::{Answer, Request, Spec},
    tool::Tool,
};
use serde::Deserialize;
use serde_json::Value;
use std::sync::Arc;

impl History {
    pub fn apply_interaction(&mut self, cursor: u64, payload: &Value) -> bool {
        if !self.questions.accepts(cursor) {
            return false;
        }
        let owner = payload["chatItemId"].as_str();
        match payload["sessionUpdate"].as_str() {
            Some("question") => {
                let Ok(request) = Request::deserialize(payload) else {
                    return false;
                };
                let Some(request) = Request::active(Some(request), false) else {
                    return false;
                };
                self.questions.update(cursor, Some(Arc::new(request)));
                if let Some(card) = self.questions.card().cloned() {
                    self.place_question(owner, &card.key, Some(card.clone()), true);
                }
                true
            }
            Some("question_resolved") => self.resolve_question(cursor, owner, payload),
            Some("plugin_setup") => self.update_plugin(owner, payload),
            _ => false,
        }
    }

    fn resolve_question(&mut self, cursor: u64, owner: Option<&str>, payload: &Value) -> bool {
        let Some(id) = payload["questionId"].as_str() else {
            return false;
        };
        let Ok(answer) = Resolution::deserialize(payload) else {
            return false;
        };
        let current = self.questions.current().filter(|q| q.question_id == id);
        let request = Request::deserialize(payload)
            .ok()
            .filter(|q| !q.questions.is_empty());
        let active = current.is_some();
        if let Some(request) = request.as_ref().or(current)
            && request.in_turn()
        {
            let card = Interaction::resolved(request, &answer).map(Arc::new);
            self.place_question(owner, &format!("question:{id}"), card, active);
        }
        if active {
            self.questions.update(cursor, None);
        }
        true
    }

    pub fn pending_owner(&self) -> Option<usize> {
        let card = self.questions.card()?;
        self.question_index(&card.key)
            .or_else(|| self.assistant_index(None))
    }

    pub fn settle_pending(&mut self) {
        if let Some(index) = self.pending_owner()
            && self.turns[index].item.is_generating
        {
            Arc::make_mut(&mut self.turns[index]).end_question_section();
        }
    }

    fn question_index(&self, key: &str) -> Option<usize> {
        self.turns.iter().rposition(|t| {
            !t.is_marker()
                && t.item.origin.as_deref() != Some("event")
                && t.item.cards().any(|c| c.key == key)
        })
    }

    fn place_question(
        &mut self,
        owner: Option<&str>,
        key: &str,
        card: Option<Arc<Interaction>>,
        active: bool,
    ) {
        let index = self.question_index(key).or_else(|| match owner {
            Some(_) => self.assistant_index(owner),
            None if active => self.assistant_index(None),
            None => None,
        });
        let Some(index) = index else { return };
        let turn = Arc::make_mut(&mut self.turns[index]);
        turn.end_question_section();
        let item = &mut turn.item;
        let cards = if item.setup_requests.iter().any(|c| c.key == key) {
            &mut item.setup_requests
        } else {
            &mut item.interactions
        };
        match card {
            Some(card) => upsert(cards, card),
            None => cards.retain(|c| c.key != key),
        }
    }

    fn update_plugin(&mut self, owner: Option<&str>, payload: &Value) -> bool {
        let Ok(record) = PluginRecord::deserialize(payload) else {
            return false;
        };
        let pending = record.state == PluginState::Pending;
        let card = Interaction::plugin(record);
        let index = self
            .turns
            .iter()
            .rposition(|turn| turn.item.plugin_setups.iter().any(|c| c.key == card.key));
        let Some(index) = index.or_else(|| {
            if pending {
                self.assistant_index(owner)
            } else {
                None
            }
        }) else {
            return false;
        };
        let turn = Arc::make_mut(&mut self.turns[index]);
        upsert(&mut turn.item.plugin_setups, Arc::new(card));
        true
    }

    fn assistant_index(&self, owner: Option<&str>) -> Option<usize> {
        self.turns.iter().rposition(|t| {
            t.item.role == "assistant"
                && t.item.origin.as_deref() != Some("event")
                && owner.is_none_or(|id| id == t.item.id)
        })
    }
}

fn upsert(cards: &mut Vec<Arc<Interaction>>, card: Arc<Interaction>) {
    if let Some(current) = cards.iter_mut().find(|c| c.key == card.key) {
        *current = card;
    } else {
        cards.push(card);
    }
}

pub(crate) fn plan_step(payload: &Value) -> Option<Tool> {
    let request = Request::deserialize(payload).ok()?;
    if request.in_turn() || request.questions.is_empty() {
        return None;
    }
    let resolution = Resolution::deserialize(payload).ok()?;
    if resolution.outcome != Outcome::Answered {
        return None;
    }
    let single = request.questions.len() == 1;
    let title = if single {
        request.questions[0].question.clone()
    } else {
        format!("Answered {} questions", request.questions.len())
    };
    let body = request
        .questions
        .iter()
        .map(|spec| {
            let entry = resolution.answers.as_ref().and_then(|a| a.get(&spec.id));
            let text = step_text(spec, entry);
            if single {
                text
            } else {
                format!("{}\n{text}", spec.question)
            }
        })
        .collect::<Vec<_>>()
        .join("\n\n");
    let mut tool = Tool::new(&serde_json::json!({
        "toolCallId":format!("question:{}", request.question_id),
        "kind":"question","status":"completed","title":title
    }));
    tool.code("Answer", body, "");
    Some(tool)
}

fn step_text(spec: &Spec, entry: Option<&Answer>) -> String {
    let Some(entry) = entry else {
        return "No answer".into();
    };
    if spec.is_secret {
        return "••••••".into();
    }
    let choices = entry.answers.join(", ");
    let note = entry.note.as_deref().unwrap_or_default();
    match (choices.is_empty(), note.is_empty()) {
        (true, true) => "No answer".into(),
        (true, false) => note.into(),
        (false, true) => choices,
        (false, false) => format!("{choices}\nNote: {note}"),
    }
}
