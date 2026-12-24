use super::OpenSubagent;
use crate::{
    model::{History, Turn},
    tool::Tool,
};
use serde::Deserialize;
use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
};

#[derive(Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct Task {
    id: String,
    tool_use_id: Option<String>,
    task_type: String,
    #[serde(default)]
    description: String,
    status: String,
}

#[derive(Clone, Default, Deserialize, PartialEq, Eq)]
#[serde(from = "Vec<Task>")]
pub(crate) struct ActiveAgents(Arc<Agents>);

#[derive(Default, PartialEq, Eq)]
struct Agents {
    tasks: Vec<Task>,
    calls: HashSet<String>,
}

impl From<Vec<Task>> for ActiveAgents {
    fn from(tasks: Vec<Task>) -> Self {
        let mut active = Agents::default();
        let mut seen = HashSet::new();
        for task in tasks {
            if task.task_type != "subagent"
                || task.id.trim().is_empty()
                || matches!(
                    task.status.as_str(),
                    "completed" | "failed" | "cancelled" | "canceled" | "stopped"
                )
                || !seen.insert(task.id.clone())
            {
                continue;
            }
            if let Some(call) = task.call() {
                active.calls.insert(call.to_owned());
            }
            active.tasks.push(task);
        }
        Self(Arc::new(active))
    }
}

impl Task {
    fn call(&self) -> Option<&str> {
        self.tool_use_id.as_deref().filter(|s| !s.trim().is_empty())
    }
}

impl ActiveAgents {
    pub(crate) fn is_empty(&self) -> bool {
        self.0.tasks.is_empty()
    }

    pub fn contains(&self, call: &str) -> bool {
        self.0.calls.contains(call)
    }

    pub fn for_turns(&self, turns: &[Arc<Turn>]) -> Self {
        if self.0.tasks.is_empty() {
            return self.clone();
        }
        self.0
            .tasks
            .iter()
            .filter(|task| {
                task.call()
                    .is_some_and(|call| turns.iter().any(|turn| turn.tool(call).is_some()))
            })
            .cloned()
            .collect::<Vec<_>>()
            .into()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Waiting {
    pub label: Option<String>,
    pub agents: Vec<OpenSubagent>,
}

impl Waiting {
    pub fn retain_previous(&mut self, previous: &Waiting) {
        let mut current: HashMap<_, _> = self
            .agents
            .iter()
            .map(|call| (call.tool_call_id.as_str(), call))
            .collect();
        let mut agents = Vec::with_capacity(previous.agents.len());
        for old in &previous.agents {
            agents.push(
                current
                    .remove(old.tool_call_id.as_str())
                    .unwrap_or(old)
                    .clone(),
            );
        }
        agents.extend(
            self.agents
                .iter()
                .filter(|call| current.contains_key(call.tool_call_id.as_str()))
                .cloned(),
        );
        self.agents = agents;
    }
}

impl History {
    pub fn agent_running(&self, id: &str, task_id: Option<&str>) -> bool {
        self.active_agents.contains(id)
            || self.active_agents.0.tasks.iter().any(|task| {
                Some(task.id.as_str()) == task_id
                    && task
                        .call()
                        .and_then(|call| self.turns.iter().rev().find_map(|turn| turn.tool(call)))
                        .is_some_and(|tool| !tool.is_agent(false))
            })
    }

    pub fn waiting_agents(&self) -> Option<(&Arc<Turn>, Waiting)> {
        let tasks = &self.active_agents.0.tasks;
        if tasks.is_empty()
            || self.questions.current().is_some()
            || self.setups.iter().any(|s| s.running())
        {
            return None;
        }
        let last = self.turns.iter().rev().find(|turn| !turn.is_marker())?;
        if last.item.role != "assistant"
            || last.item.is_generating
            || last.item.has_stop_notice()
            || last.response().is_none()
        {
            return None;
        }
        let mut agents = Vec::new();
        let mut unresolved = Vec::new();
        let mut shown = HashSet::new();
        for task in tasks {
            if let Some(agent) = self.waiting_call(task) {
                if shown.insert(agent.tool_call_id.clone()) {
                    agents.push(agent)
                }
            } else {
                unresolved.push(task)
            }
        }
        let label = unresolved.first().map(|task| {
            let name = task
                .description
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ");
            let name = if name.is_empty() {
                "background task"
            } else {
                &name
            };
            match unresolved.len() - 1 {
                0 => format!("Waiting on {name}…"),
                n => format!("Waiting on {name} and {n} more…"),
            }
        });
        Some((last, Waiting { label, agents }))
    }

    fn waiting_call(&self, task: &Task) -> Option<OpenSubagent> {
        let id = task.call()?;
        let (owner, tool) = self
            .turns
            .iter()
            .rev()
            .find_map(|turn| Some((turn, turn.tool(id)?)))?;
        if tool.is_agent(false) {
            if tool
                .task_id
                .as_ref()
                .is_some_and(|stored| stored != &task.id)
            {
                return None;
            }
            return self.open_agent(owner, tool);
        }
        for turn in self.turns.iter().rev() {
            for key in turn.tools().candidates.iter().rev() {
                if let crate::model::Content::Tool(spawn) = &turn.blocks[key].content
                    && spawn.is_agent(false)
                    && spawn.task_id.as_ref() == Some(&task.id)
                {
                    return self.open_agent(turn, spawn);
                }
            }
        }
        None
    }

    pub fn open_agent(&self, turn: &Turn, tool: &Tool) -> Option<OpenSubagent> {
        if tool.id.trim().is_empty() || !turn.agent(tool) {
            return None;
        }
        let source = if tool.has_input {
            tool
        } else {
            self.turns
                .iter()
                .rev()
                .find_map(|turn| turn.tool(&tool.id).filter(|source| source.has_input))
                .unwrap_or(tool)
        };
        Some(OpenSubagent {
            tool_call_id: tool.id.clone(),
            task_id: tool.task_id.clone().or_else(|| source.task_id.clone()),
            title: source.title.clone(),
            new_tab: false,
        })
    }
}
