use crate::model::{Content, Key, Turn};
use crate::tool::Tool;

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
    Agent(&'a Key),
    Tools(Vec<&'a Key>),
}

pub(crate) fn steps<'a>(turn: &Turn, work: &[&'a Key]) -> Vec<Step<'a>> {
    let mut steps = Vec::new();
    for &key in work {
        match &turn.blocks[key].content {
            Content::Tool(tool) if turn.agent(tool) => steps.push(Step::Agent(key)),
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
    for tool in tools {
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
