use crate::config::{Configuration, Pick};
use gpui_component::input::{InlineTokenSpan, Rope};
use serde::Deserialize;
use std::{collections::HashSet, ops::Range};

#[derive(Debug, Clone, Deserialize)]
pub(crate) struct Skill {
    pub name: String,
    #[serde(default, deserialize_with = "crate::nullable")]
    description: String,
    #[serde(default)]
    invocation: String,
    #[serde(default, deserialize_with = "crate::nullable")]
    source: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NativeSkills {
    skills: Vec<Skill>,
    invocation_prefix: String,
    #[serde(default, deserialize_with = "crate::nullable")]
    commands: Vec<String>,
}

#[derive(Deserialize)]
pub(crate) struct ComposerSkills {
    pub skills: Vec<Skill>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Token {
    pub range: Range<usize>,
    query: String,
    commands: bool,
}

impl Token {
    pub fn parse(text: &Rope, selection: Range<usize>, quotes: &[InlineTokenSpan]) -> Option<Self> {
        let caret = selection.start;
        if !selection.is_empty() || caret > text.len() || !text.is_char_boundary(caret) {
            return None;
        }
        let mut before = text.char_indices_at(caret).reversed();
        while let Some((index, ch)) = before.next() {
            if ch.is_whitespace() {
                return None;
            }
            if matches!(ch, '/' | '$') {
                if before.next().is_some_and(|(_, prev)| !prev.is_whitespace()) {
                    return None;
                }
                if quotes.iter().any(|quote| {
                    let span = quote.range();
                    span.start < caret && index < span.end
                }) {
                    return None;
                }
                return Some(Self {
                    range: index..caret,
                    query: text.slice(index + 1..caret).to_string().to_lowercase(),
                    commands: ch == '/',
                });
            }
        }
        None
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Command {
    Insert,
    Configure(Pick),
    Goal,
    Compact,
    Fork,
}

#[derive(Clone, Debug)]
pub(crate) struct Item {
    pub title: String,
    pub description: String,
    pub source: &'static str,
    pub command: Command,
}

#[derive(Default)]
pub(crate) struct Availability {
    pub has_agent: bool,
    pub sent_first: bool,
    pub running: bool,
    pub editing_queue: bool,
}

#[derive(Default)]
pub(crate) struct Commands {
    pub compact: bool,
    pub fork: bool,
    skills: Vec<(String, Item)>,
}

impl Commands {
    pub fn merge(native: Option<&NativeSkills>, extra: &[Skill]) -> Self {
        let prefix = native.map_or("/", |n| &n.invocation_prefix);
        let mut skills = Vec::new();
        let mut names = HashSet::new();
        for skill in native.into_iter().flat_map(|n| &n.skills) {
            let name = skill.name.to_lowercase();
            names.insert(name.clone());
            let source = match skill.source.as_str() {
                "builtin" => "Built-in",
                "project" => "Project",
                "user" => "Personal",
                "plugin" => "Plugin",
                "codevisor" => "Codevisor",
                _ => "",
            };
            skills.push((
                name,
                Item {
                    title: skill.invocation.clone(),
                    description: skill.description.clone(),
                    source,
                    command: Command::Insert,
                },
            ));
        }
        for skill in extra {
            let name = skill.name.to_lowercase();
            if !names.insert(name.clone()) {
                continue;
            }
            skills.push((
                name,
                Item {
                    title: format!("{prefix}{}", skill.name),
                    description: skill.description.clone(),
                    source: "Codevisor",
                    command: Command::Insert,
                },
            ));
        }
        skills.sort_by(|(a, x), (b, y)| (a, &x.title).cmp(&(b, &y.title)));
        let supports = |cmd: &str| native.is_some_and(|n| n.commands.iter().any(|c| c == cmd));
        Self {
            compact: supports("compact"),
            fork: supports("fork"),
            skills,
        }
    }

    pub fn matches(
        &self,
        token: &Token,
        config: &Configuration,
        previous: Option<&str>,
        availability: Availability,
    ) -> Vec<Item> {
        let query = &token.query;
        let mut items = Vec::new();
        let mut add = |name: &str, description: &str, command: Command| {
            if token.commands && name.starts_with(query) {
                items.push(Item {
                    title: format!("/{name}"),
                    description: description.into(),
                    source: "",
                    command,
                });
            }
        };
        if let Some((_, pick)) = config.plan() {
            add("plan", "Toggle plan mode", Command::Configure(pick));
        }
        if config.goals && !availability.editing_queue {
            add("goal", "Toggle goal mode", Command::Goal);
        }
        if let Some((on, pick)) = config.persistent(previous) {
            add(
                "persistent",
                if on {
                    "Turn off Persistent mode"
                } else {
                    "Turn on Persistent mode"
                },
                Command::Configure(pick),
            );
        }
        if self.compact && (availability.has_agent || availability.sent_first) {
            add(
                "compact",
                "Summarize the chat to free up context",
                Command::Compact,
            );
        }
        if self.fork && availability.has_agent && !availability.running && !config.is_side_chat {
            add("fork", "Continue this chat in a new chat", Command::Fork);
        }
        let mut prefixed = Vec::new();
        let mut contained = Vec::new();
        for (name, item) in &self.skills {
            if name == query {
                items.push(item.clone());
            } else if name.starts_with(query) {
                prefixed.push(item.clone());
            } else if name.contains(query) {
                contained.push(item.clone());
            }
        }
        items.extend(prefixed);
        items.extend(contained);
        items
    }
}
