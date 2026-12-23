use crate::{config::Setting, question::Request, slash::NativeSkills};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Attachment {
    #[serde(alias = "id")]
    pub file_id: String,
    pub name: String,
    pub mime_type: String,
    pub size_bytes: u64,
    pub kind: String,
}

#[derive(Clone, Debug, Deserialize)]
pub(crate) struct Queued {
    pub id: String,
    pub text: String,
    #[serde(default, deserialize_with = "crate::nullable")]
    pub attachments: Vec<Attachment>,
    #[serde(default, deserialize_with = "crate::nullable")]
    origin: String,
    #[serde(default, deserialize_with = "crate::nullable")]
    steered: bool,
    attribution: Option<Attribution>,
}

#[derive(Clone, Debug, Deserialize)]
struct Attribution {
    plugin: String,
}

impl Queued {
    pub fn sender(&self) -> Option<&str> {
        let name = self.attribution.as_ref()?.plugin.trim();
        (!name.is_empty()).then_some(name)
    }

    pub fn visible(&self) -> bool {
        self.origin != "system" && !self.steered
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Goal {
    pub objective: String,
    pub status: String,
    #[serde(default)]
    pub tokens_used: u64,
    #[serde(default)]
    pub time_used_seconds: f64,
}

#[derive(Debug, Deserialize)]
pub(crate) struct Plan {
    pub entries: Vec<Todo>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct Todo {
    pub content: String,
    pub status: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UpdateGate {
    pub harness_name: String,
}

#[derive(Debug, Deserialize)]
struct TextResource {
    fields: Vec<TextField>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TextField {
    size_bytes: usize,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Message {
    role: String,
    text: String,
    is_generating: bool,
    text_resource: Option<TextResource>,
    message_id: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct Summary {
    pub harness_id: String,
    #[serde(deserialize_with = "crate::nullable")]
    pub agent_session_id: String,
    pub project_id: String,
    pub cwd: String,
    pub config_selections: BTreeMap<String, String>,
    pub unavailable_config_selections: BTreeMap<String, String>,
    pub sidebar_state: String,
    #[serde(deserialize_with = "crate::nullable")]
    pub pending_plan_approval: bool,
}

#[derive(Debug, Deserialize)]
#[serde(
    tag = "sessionUpdate",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
enum StateUpdate {
    ConfigOptionUpdate {
        config_options: Vec<Setting>,
    },
    CurrentModeUpdate {
        current_mode_id: String,
    },
    #[serde(other)]
    Unknown,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Detail {
    pub session: Summary,
    pub prompt_queue: Vec<Queued>,
    pub event_cursor: u64,
    next_before: Option<String>,
    pub pending_question: Option<Request>,
    #[serde(default, deserialize_with = "crate::nullable")]
    pending_plan_approval: bool,
    pub goal: Option<Goal>,
    pub session_plan: Option<Plan>,
    pub update_gate: Option<UpdateGate>,
    pub auto_resume: Option<AutoResume>,
    pub skills: Option<NativeSkills>,
    #[serde(default)]
    state_updates: Vec<StateUpdate>,
    #[serde(default)]
    conversation: Vec<Message>,
    #[serde(default)]
    items: Vec<Message>,
}

impl Detail {
    pub fn has_agent(&self) -> bool {
        !self.session.agent_session_id.is_empty()
    }
    pub fn has_prompt(&self) -> bool {
        self.messages().iter().any(|m| m.role == "user") || self.queue().next().is_some()
    }

    pub fn fresh(&self) -> bool {
        !self.has_agent()
            && self.messages().is_empty()
            && self.prompt_queue.is_empty()
            && !self.running()
    }
    pub fn running(&self) -> bool {
        self.session.sidebar_state == "inProgress"
            || self.messages().last().is_some_and(|m| m.is_generating)
    }
    fn messages(&self) -> &[Message] {
        if self.items.is_empty() {
            &self.conversation
        } else {
            &self.items
        }
    }
    pub fn approvals(&self) -> Option<Request> {
        Request::active(
            self.pending_question.clone(),
            self.pending_plan_approval || self.session.pending_plan_approval,
        )
    }
    pub fn options(&self) -> &[Setting] {
        self.state_updates
            .iter()
            .rev()
            .find_map(|s| match s {
                StateUpdate::ConfigOptionUpdate { config_options } => {
                    Some(config_options.as_slice())
                }
                _ => None,
            })
            .unwrap_or_default()
    }
    pub fn current_mode(&self) -> Option<&str> {
        self.state_updates.iter().rev().find_map(|s| match s {
            StateUpdate::CurrentModeUpdate { current_mode_id } => Some(current_mode_id.as_str()),
            _ => None,
        })
    }
    pub fn queue(&self) -> impl Iterator<Item = &Queued> + Clone {
        self.prompt_queue.iter().filter(|q| q.visible())
    }
    pub fn reorder(&self, from: &str, to: &str) -> Option<Vec<String>> {
        let mut ids: Vec<_> = self.queue().map(|q| q.id.clone()).collect();
        let source = ids.iter().position(|id| id == from)?;
        let target = ids.iter().position(|id| id == to)?;
        if source == target {
            return None;
        }
        let moved = ids.remove(source);
        ids.insert(target, moved);
        Some(ids)
    }
    pub fn received(&self, id: &str) -> bool {
        self.messages().iter().any(|m| {
            m.message_id
                .as_deref()
                .is_some_and(|v| v.eq_ignore_ascii_case(id))
        }) || self
            .prompt_queue
            .iter()
            .any(|q| q.id.eq_ignore_ascii_case(id))
    }
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HistoryPage {
    items: Vec<Message>,
    next_before: Option<String>,
}

fn prompts(messages: &[Message]) -> Vec<String> {
    let mut entries = Vec::new();
    for m in messages.iter().filter(|m| {
        m.role == "user"
            && m.text_resource
                .as_ref()
                .and_then(|resource| resource.fields.first())
                // The server includes a resource even for fully inline UTF-16 text.
                .is_none_or(|field| field.size_bytes <= m.text.encode_utf16().count() * 2)
    }) {
        let text = m.text.trim();
        if !text.is_empty() && entries.last().is_none_or(|e| e != text) {
            entries.push(text.to_owned());
        }
    }
    entries
}

#[derive(Default)]
pub(crate) struct History {
    entries: Vec<String>,
    index: Option<usize>,
    tail_start: usize,
    tail_cursor: Option<String>,
    next: Option<String>,
}

impl History {
    pub fn reset_cursor(&mut self) {
        self.index = None;
    }

    pub fn update(&mut self, detail: &Detail) -> bool {
        let entries = prompts(detail.messages());
        if self.tail_cursor == detail.next_before && self.entries[self.tail_start..] == entries {
            return false;
        }
        *self = Self {
            entries,
            tail_cursor: detail.next_before.clone(),
            next: detail.next_before.clone(),
            ..Default::default()
        };
        true
    }

    pub fn before(&self, current: &str) -> Option<&str> {
        if (self.index == Some(0) && self.entries[0] == current)
            || (self.entries.is_empty() && current.is_empty())
        {
            self.next.as_deref()
        } else {
            None
        }
    }

    pub fn prepend(&mut self, page: HistoryPage) {
        let mut older = prompts(&page.items);
        if older.last() == self.entries.first() {
            older.pop();
        }
        self.tail_start += older.len();
        if let Some(index) = &mut self.index {
            *index += older.len();
        }
        older.append(&mut self.entries);
        self.entries = older;
        self.next = page
            .next_before
            .filter(|cursor| Some(cursor) != self.next.as_ref());
    }

    pub fn step(&mut self, current: &str, older: bool) -> Option<&str> {
        let mut index = match self.index {
            Some(index) if self.entries[index] == current => index,
            _ if current.is_empty() => self.entries.len(),
            _ => {
                self.index = None;
                return None;
            }
        };
        if older {
            index = index.checked_sub(1)?;
        } else {
            if index == self.entries.len() {
                return None;
            }
            index += 1;
        }
        self.index = (index < self.entries.len()).then_some(index);
        Some(self.entries.get(index).map_or("", String::as_str))
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AutoResume {
    pub state: Option<String>,
    pub resumes_at: Option<String>,
}
