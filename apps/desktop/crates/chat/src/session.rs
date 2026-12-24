mod echoes;
mod reads;
mod runner;
mod summary;

use crate::{config::Setting, question::Request, slash::NativeSkills};
use desktop_transcript::AppAttribution;
pub(crate) use echoes::Echoes;
pub(crate) use reads::{RunnerRead, SessionReads};
pub(crate) use runner::Runner;
pub use runner::reopen_runner_chat;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

pub(crate) fn same_message_id(left: &str, right: &str, runner: bool) -> bool {
    left == right || (!runner && left.eq_ignore_ascii_case(right))
}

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
#[serde(rename_all = "camelCase")]
pub(crate) struct Queued {
    pub id: String,
    pub session_id: Option<String>,
    pub created_at: Option<String>,
    pub text: String,
    #[serde(default, deserialize_with = "crate::nullable")]
    pub attachments: Vec<Attachment>,
    #[serde(default, deserialize_with = "crate::nullable")]
    origin: String,
    #[serde(default, deserialize_with = "crate::nullable")]
    steered: bool,
    pub attribution: Option<AppAttribution>,
}

impl Queued {
    pub fn sender(&self) -> Option<&str> {
        self.attribution.as_ref().map(AppAttribution::sender)
    }

    pub fn visible(&self) -> bool {
        self.origin != "system" && !self.steered
    }

    pub fn waiting_on_tool(&self) -> bool {
        self.origin != "system" && self.steered
    }

    pub fn matches_message(&self, id: &str, source: Option<&AppAttribution>, runner: bool) -> bool {
        same_message_id(&self.id, id, runner) && self.attribution.as_ref() == source
    }

    fn belongs_to(&self, session: &str, runner: bool) -> bool {
        if runner {
            return self.session_id.as_deref() == Some(session) && !self.id.is_empty();
        }
        !self.id.trim().is_empty()
            && self
                .session_id
                .as_ref()
                .is_none_or(|id| id.eq_ignore_ascii_case(session))
    }

    pub fn validate(items: &[Self], session: &str, runner: bool) -> anyhow::Result<()> {
        let mut ids = HashSet::new();
        anyhow::ensure!(
            items.iter().all(|item| item.belongs_to(session, runner)
                && (!runner
                    || (!item.steered
                        && Runner::valid_message_id(&item.id)
                        && ids.insert(item.id.as_str())))),
            "Queue does not belong to this chat."
        );
        Ok(())
    }

    pub fn can_prioritize(&self, runner: bool, steering: bool) -> bool {
        self.visible()
            && if runner {
                self.attachments.is_empty()
            } else {
                steering
            }
    }

    pub fn runner_priority(items: &[Self], id: &str) -> anyhow::Result<()> {
        let item = items
            .iter()
            .find(|item| item.id == id && item.visible())
            .ok_or_else(|| anyhow::anyhow!("This message is no longer queued."))?;
        anyhow::ensure!(
            item.can_prioritize(true, false),
            crate::upload::RUNNER_ATTACHMENTS_UNAVAILABLE
        );
        Ok(())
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
    id: String,
    sequence: Option<u64>,
    session_id: Option<String>,
    role: String,
    origin: Option<String>,
    text: String,
    is_generating: bool,
    text_resource: Option<TextResource>,
    message_id: Option<String>,
    attribution: Option<AppAttribution>,
}

impl Message {
    fn is_prompt(&self) -> bool {
        self.role == "user" && !matches!(self.origin.as_deref(), Some("event" | "fork" | "system"))
    }

    fn belongs_to(&self, session: &str) -> bool {
        self.session_id
            .as_ref()
            .is_none_or(|id| id.eq_ignore_ascii_case(session))
    }
}

#[derive(Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct Summary {
    #[serde(skip)]
    title_baseline: Option<Box<summary::TitleBaseline>>,
    pub id: String,
    pub server_id: String,
    pub harness_id: String,
    pub harness_account_id: Option<String>,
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
    #[serde(deserialize_with = "summary::hydrate")]
    pub session: Summary,
    #[serde(skip)]
    pub runner: bool,
    #[serde(skip)]
    pub read: Option<RunnerRead>,
    pub prompt_queue: Vec<Queued>,
    pub event_cursor: u64,
    next_before: Option<String>,
    pub pending_question: Option<Request>,
    #[serde(default, deserialize_with = "crate::nullable")]
    pending_plan_approval: bool,
    pub goal: Option<Goal>,
    pub session_plan: Option<Plan>,
    pub update_gate: Option<UpdateGate>,
    pub auto_resume: Option<desktop_transcript::AutoResume>,
    pub skills: Option<NativeSkills>,
    #[serde(default)]
    state_updates: Vec<StateUpdate>,
    #[serde(default)]
    conversation: Vec<Message>,
    #[serde(default)]
    items: Vec<Message>,
    #[serde(skip)]
    pub earlier_echoes: Echoes,
}

impl Detail {
    pub fn belongs_to(&self, session: &str) -> bool {
        self.session.id == session
            || (!self.runner && self.session.id.eq_ignore_ascii_case(session))
    }

    pub fn has_agent(&self) -> bool {
        !self.session.agent_session_id.is_empty()
    }
    pub fn has_prompt(&self) -> bool {
        self.messages()
            .iter()
            .any(|m| m.belongs_to(&self.session.id) && m.is_prompt())
            || self.queue().next().is_some()
    }

    pub fn fresh(&self) -> bool {
        !self.runner
            && !self.has_agent()
            && self.messages().is_empty()
            && self.prompt_queue.is_empty()
            && !self.running()
    }
    pub fn waiting_for_user(&self) -> bool {
        self.session.sidebar_state == "waitingForUser"
            || self.pending_question.is_some()
            || self.pending_plan_approval
            || self.session.pending_plan_approval
    }
    pub fn running(&self) -> bool {
        if self.runner && self.waiting_for_user() {
            return false;
        }
        self.session.sidebar_state == "inProgress"
            || if self.runner {
                self.items
                    .iter()
                    .any(|m| m.role == "assistant" && m.is_generating)
            } else {
                self.messages().last().is_some_and(|m| m.is_generating)
            }
    }
    pub(crate) fn resume_target(&self) -> Option<desktop_transcript::CancelAutoResume> {
        if self.runner || self.running() {
            return None;
        }
        let schedule = self.auto_resume.as_ref().filter(|r| r.scheduled())?;
        let assistant = self
            .messages()
            .iter()
            .rev()
            .find(|m| !matches!(m.origin.as_deref(), Some("fork" | "event")))?;
        if assistant.role != "assistant"
            || assistant.id.trim().is_empty()
            || assistant.is_generating
            || !assistant.belongs_to(&self.session.id)
        {
            return None;
        }
        Some(desktop_transcript::CancelAutoResume {
            assistant_id: assistant.id.clone(),
            schedule: schedule.clone(),
        })
    }

    pub(crate) fn matches_resume(&self, target: &desktop_transcript::CancelAutoResume) -> bool {
        self.resume_target().is_some_and(|current| {
            current.assistant_id == target.assistant_id
                && current.schedule.matches_schedule(&target.schedule)
        })
    }

    pub fn last_assistant(&self) -> Option<&str> {
        let last = self.messages().last()?;
        (last.role == "assistant" && !last.id.is_empty()).then_some(&last.id)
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
        self.unsettled_queue().filter(|q| q.visible())
    }
    pub fn steers(&self) -> impl Iterator<Item = &Queued> + Clone {
        self.unsettled_queue().filter(|q| q.waiting_on_tool())
    }
    fn unsettled_queue(&self) -> impl Iterator<Item = &Queued> + Clone {
        self.prompt_queue.iter().filter(|q| {
            q.belongs_to(&self.session.id, self.runner)
                && !self.echoed(&q.id, q.attribution.as_ref())
        })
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
        if self.runner {
            let mut reordered = ids.into_iter();
            return self
                .unsettled_queue()
                .map(|item| {
                    if item.visible() {
                        reordered.next()
                    } else {
                        Some(item.id.clone())
                    }
                })
                .collect();
        }
        Some(ids)
    }
    pub fn echoed(&self, id: &str, source: Option<&AppAttribution>) -> bool {
        self.earlier_echoes.contains(id, source, self.runner)
            || self.messages().iter().any(|m| {
                m.is_prompt()
                    && m.attribution.as_ref() == source
                    && m.belongs_to(&self.session.id)
                    && m.message_id
                        .as_deref()
                        .is_some_and(|v| same_message_id(v, id, self.runner))
            })
    }
    pub fn received(&self, id: &str) -> bool {
        self.echoed(id, None)
            || self.prompt_queue.iter().any(|q| {
                q.origin != "system"
                    && q.belongs_to(&self.session.id, self.runner)
                    && q.matches_message(id, None, self.runner)
            })
    }
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HistoryPage {
    items: Vec<Message>,
    next_before: Option<String>,
}

fn prompts(session: &str, messages: &[Message]) -> Vec<String> {
    let mut entries = Vec::new();
    for m in messages.iter().filter(|m| {
        m.is_prompt()
            && m.belongs_to(session)
            && m.attribution.is_none()
            && m.text_resource
                .as_ref()
                .and_then(|resource| resource.fields.first())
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
    session: String,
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
        let session = &detail.session.id;
        let entries = prompts(session, detail.messages());
        if self.session.eq_ignore_ascii_case(session)
            && self.tail_cursor == detail.next_before
            && self.entries[self.tail_start..] == entries
        {
            return false;
        }
        *self = Self {
            session: session.clone(),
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
        let mut older = prompts(&self.session, &page.items);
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
