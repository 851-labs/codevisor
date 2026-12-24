use super::OpenSubagent;
use crate::{
    model::{History, Turn},
    tool::Tool,
};
use serde::Deserialize;
use std::{collections::HashMap, sync::Arc};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Task {
    id: String,
    tool_use_id: Option<String>,
    task_type: String,
    status: String,
}

#[derive(Clone, Default, Deserialize, PartialEq, Eq)]
#[serde(from = "Vec<Task>")]
pub(crate) struct ActiveAgents(Arc<HashMap<String, String>>);

impl From<Vec<Task>> for ActiveAgents {
    fn from(tasks: Vec<Task>) -> Self {
        Self(Arc::new(
            tasks
                .into_iter()
                .filter(|task| {
                    task.task_type == "subagent"
                        && !matches!(
                            task.status.as_str(),
                            "completed" | "failed" | "cancelled" | "stopped"
                        )
                })
                .filter_map(|task| Some((task.tool_use_id?, task.id)))
                .collect(),
        ))
    }
}

impl ActiveAgents {
    pub fn contains(&self, call: &str) -> bool {
        self.0.contains_key(call)
    }

    pub fn for_turns(&self, turns: &[Arc<Turn>]) -> Self {
        if self.0.is_empty() {
            return self.clone();
        }
        let calls = self
            .0
            .iter()
            .filter(|(call, _)| turns.iter().any(|turn| turn.tool(call).is_some()))
            .map(|(call, task)| (call.clone(), task.clone()))
            .collect();
        Self(Arc::new(calls))
    }
}

impl History {
    pub fn agent_running(&self, id: &str, task_id: Option<&str>) -> bool {
        self.active_agents.contains(id)
            || self.active_agents.0.iter().any(|(call, task)| {
                Some(task.as_str()) == task_id
                    && self
                        .turns
                        .iter()
                        .rev()
                        .find_map(|turn| turn.tool(call))
                        .is_some_and(|tool| !tool.is_agent(false))
            })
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
