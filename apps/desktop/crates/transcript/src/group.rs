use crate::model::{Content, Key, Turn};
use crate::tool::Tool;

pub(crate) enum Step<'a> {
    Text(&'a Key),
    Agent(&'a Key),
    Tools(Vec<&'a Key>),
}

pub(crate) fn steps<'a>(turn: &Turn, work: &[&'a Key]) -> Vec<Step<'a>> {
    let parents = turn
        .blocks
        .values()
        .filter_map(|b| b.parent.as_deref())
        .collect::<std::collections::HashSet<_>>();
    let mut steps = Vec::new();
    for &key in work {
        match &turn.blocks[key].content {
            Content::Tool(tool)
                if tool.kind == "agent"
                    || tool.kind == "subagent"
                    || parents.contains(tool.id.as_str()) =>
            {
                steps.push(Step::Agent(key))
            }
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

// Swift keeps the three most recent commentary lines and all intervening tools visible.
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
