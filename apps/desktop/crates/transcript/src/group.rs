use crate::model::{Content, Key, Turn};
use crate::tool::Tool;

#[derive(Clone, Copy, Eq, PartialEq)]
pub(crate) enum ImageActivity {
    Generating,
    Failed,
    Cancelled,
    Stopped,
    Unavailable,
    Deferred,
}

impl ImageActivity {
    pub(crate) fn label(self) -> &'static str {
        match self {
            Self::Generating => "Generating image…",
            Self::Failed => "Image generation failed",
            Self::Cancelled => "Image generation cancelled",
            Self::Stopped => "Image generation stopped",
            Self::Unavailable => "Generated image unavailable",
            Self::Deferred => "Generated image",
        }
    }
}

impl crate::rows::Row {
    pub(crate) fn image_activity(&self, tool: &Tool) -> Option<ImageActivity> {
        if self.depth != 0
            || self.turn.mirrored_agents.is_some()
            || tool.kind != "image_generation"
            || tool.generated.is_some()
        {
            return None;
        }
        Some(match tool.status.as_str() {
            "completed" if tool.deferred.is_some() => ImageActivity::Deferred,
            "completed" => ImageActivity::Unavailable,
            "failed" => ImageActivity::Failed,
            "cancelled" => ImageActivity::Cancelled,
            _ if self.turn.item.is_generating => ImageActivity::Generating,
            _ => ImageActivity::Stopped,
        })
    }
}

pub(crate) struct Work<'a> {
    pub response: Option<&'a Key>,
    pub sections: [Vec<&'a Key>; 2],
    pub images: Vec<&'a Key>,
    pub running: bool,
}

impl<'a> Work<'a> {
    pub fn new(turn: &'a Turn) -> Self {
        let response = turn.response().map(|(key, _)| key);
        let mut sections = [Vec::new(), Vec::new()];
        let mut images = Vec::new();
        let mut running = false;
        for (key, block) in &turn.blocks {
            if Some(key) == response || (turn.mirrored_agents.is_none() && block.parent.is_some()) {
                continue;
            }
            match &block.content {
                Content::Compaction(_) => continue,
                Content::Text(msg) if msg.text.trim().is_empty() => continue,
                Content::Tool(tool) => {
                    running |= !tool.settled();
                    if tool.kind == "image_generation" {
                        if tool.generated.is_none() {
                            images.push(key);
                        }
                        continue;
                    }
                }
                _ => {}
            }
            let implementation = turn.plan_at.is_some_and(|at| key.0 > at);
            sections[usize::from(implementation)].push(key);
        }
        Self {
            response,
            sections,
            images,
            running,
        }
    }
}

pub(crate) enum Step<'a> {
    Text(&'a Key),
    Standalone(&'a Key),
    Tools(Vec<&'a Key>),
}

pub(crate) fn steps<'a>(turn: &Turn, work: &[&'a Key]) -> Vec<Step<'a>> {
    let mut steps = Vec::new();
    for &key in work {
        match &turn.blocks[key].content {
            Content::Tool(tool) if turn.agent(tool) => steps.push(Step::Standalone(key)),
            Content::Tool(_) => {
                if let Some(Step::Tools(group)) = steps.last_mut() {
                    group.push(key);
                } else {
                    steps.push(Step::Tools(vec![key]));
                }
            }
            Content::Text(_) => steps.push(Step::Text(key)),
            Content::Compaction(_) => {}
        }
    }
    for step in &mut steps {
        if let Step::Tools(keys) = step
            && let [key] = keys.as_slice()
            && let Content::Tool(tool) = &turn.blocks[*key].content
            && tool.standalone_workflow()
        {
            *step = Step::Standalone(key);
        }
    }
    steps
}

pub(crate) fn hidden_count(steps: &[Step<'_>]) -> usize {
    steps
        .iter()
        .enumerate()
        .rev()
        .filter(|(_, s)| matches!(s, Step::Text(_)))
        .nth(2)
        .map_or(0, |(i, _)| i)
}

pub(crate) fn summary(turn: &Turn, keys: &[&Key], expanded: bool) -> String {
    let calls = keys
        .iter()
        .filter_map(|key| match &turn.blocks[*key].content {
            Content::Tool(tool) => Some(tool.as_ref()),
            _ => None,
        });
    describe(calls, turn.item.is_generating && !expanded)
}

fn describe<'a>(tools: impl Iterator<Item = &'a Tool>, live: bool) -> String {
    let mut counts: Vec<(&str, usize)> = Vec::new();
    let mut busy = false;
    let mut last = None;
    let mut integrations = 0;
    let mut total = 0;
    for tool in tools {
        total += 1;
        integrations += usize::from(tool.integration.is_some());
        busy |= !tool.settled();
        last = Some(tool);
        let category = match tool.kind.as_str() {
            kind @ ("read" | "search" | "execute" | "edit" | "fetch" | "move" | "delete"
            | "question" | "web_search") => kind,
            _ => "other",
        };
        if let Some((_, count)) = counts.iter_mut().find(|(k, _)| *k == category) {
            *count += 1;
        } else {
            counts.push((category, 1));
        }
    }
    if live
        && busy
        && let Some(tool) = last
    {
        return tool.title.clone();
    }
    if integrations == total
        && let Some(tool) = last
    {
        return match integrations {
            1 if tool.standalone_workflow() => tool.title.clone(),
            1 => "Used an integration tool".into(),
            n => format!("Used {n} integration tools"),
        };
    }
    let mut phrases = counts
        .into_iter()
        .map(|(kind, n)| phrase(kind, n))
        .collect::<Vec<_>>();
    let Some(last) = phrases.pop() else {
        return String::new();
    };
    let mut text = match phrases.len() {
        0 => last,
        1 => format!("{} and {last}", phrases[0]),
        _ => format!("{}, and {last}", phrases.join(", ")),
    };
    text[..1].make_ascii_uppercase();
    text
}

fn phrase(kind: &str, n: usize) -> String {
    let (verb, object) = match kind {
        "read" => ("read", "file"),
        "search" => return "searched code".into(),
        "web_search" if n == 1 => return "searched the web".into(),
        "web_search" => return format!("ran {n} web searches"),
        "execute" => ("ran", "command"),
        "edit" => ("edited", "file"),
        "fetch" => ("fetched", "resource"),
        "move" => ("moved", "file"),
        "delete" => ("deleted", "file"),
        "question" => ("asked", "question"),
        _ => ("ran", "tool"),
    };
    if n == 1 {
        format!("{verb} a {object}")
    } else {
        format!("{verb} {n} {object}s")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn all_integration_groups_use_swift_titles_while_mixed_groups_keep_action_counts() {
        let skill = Tool::new(
            &json!({"title":"codevisor.skills","kind":"other","status":"completed","rawInput":{"name":"files"}}),
        );
        let workflow = Tool::new(
            &json!({"title":"codevisor.execute","kind":"other","status":"completed","rawInput":{"description":"Check changes"}}),
        );
        let search = Tool::new(&json!({"title":"ToolSearch","kind":"other","status":"completed"}));
        let file = Tool::new(&json!({"title":"Read","kind":"read","status":"completed"}));
        assert_eq!(
            describe([&skill].into_iter(), false),
            "Read the files skill"
        );
        assert_eq!(describe([&workflow].into_iter(), false), "Check changes");
        assert_eq!(
            describe([&search].into_iter(), false),
            "Used an integration tool"
        );
        assert_eq!(
            describe([&search, &workflow, &skill].into_iter(), false),
            "Used 3 integration tools"
        );
        assert_eq!(
            describe([&skill, &file].into_iter(), false),
            describe([&search, &file].into_iter(), false)
        );
    }

    #[test]
    fn group_preserves_first_seen_order_and_reports_the_live_call() {
        let tools=["read","search","read","execute"].map(|kind|Tool::new(&json!({
            "kind":kind, "title":"Running tests", "status":if kind=="execute" {"in_progress"}else{"completed"}
        })));
        assert_eq!(
            describe(tools.iter(), false),
            "Read 2 files, searched code, and ran a command"
        );
        assert_eq!(describe(tools.iter(), true), "Running tests");
    }
}
