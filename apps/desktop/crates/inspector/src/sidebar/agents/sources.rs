use super::{
    Agent, Agents, Bots, Chat, Client, ConnectionId, Inspected, Mark, Navigation, Relation, Session,
};
use chrono::DateTime;
use std::{
    collections::{HashMap, HashSet},
    rc::Rc,
};

pub(super) type Source<'a> = (&'a str, &'a Client, &'a Navigation);
type Key<'a> = (&'a str, &'a str);

type Record<'a> = (Source<'a>, &'a Session);

pub(super) struct Sources<'a, 'b> {
    sessions: HashMap<(&'a str, String), Option<Record<'a>>>,
    pub(super) bots: &'b Bots,
}

pub(super) fn resolve<'a>(
    server: &str,
    session: Option<&str>,
    inspected: Option<ConnectionId>,
    sources: &[Source<'a>],
    bots: &Bots,
) -> (Agents, Option<&'a Navigation>) {
    let Some(id) = session else {
        return (Agents::default(), None);
    };
    let sources = Sources::new(sources, bots);
    let Some(chat) = sources.chat(server, id) else {
        return (Agents::default(), None);
    };
    let (_, client, nav) = chat.source;
    if inspected.is_some_and(|owner| owner != client.connection_id()) {
        return (Agents::default(), None);
    }
    (sources.family(chat, inspected.is_some()), Some(nav))
}

impl<'a, 'b> Sources<'a, 'b> {
    fn new(sources: &[Source<'a>], bots: &'b Bots) -> Self {
        let mut names = HashMap::new();
        let mut connections = HashMap::new();
        for &(server, client, _) in sources {
            *names.entry(server).or_insert(0) += 1;
            *connections.entry(client.connection_id()).or_insert(0) += 1;
        }
        let mut sessions = HashMap::new();
        for &source in sources {
            let (server, client, nav) = source;
            if server.trim().is_empty()
                || names[server] != 1
                || connections[&client.connection_id()] != 1
            {
                continue;
            }
            for session in &nav.sessions {
                sessions
                    .entry((server, session.id.to_ascii_lowercase()))
                    .and_modify(|entry| *entry = None)
                    .or_insert(Some((source, session)));
            }
        }
        Self { sessions, bots }
    }

    pub(super) fn record(&self, server: &str, id: &str) -> Option<Record<'a>> {
        *self.sessions.get(&(server, id.to_ascii_lowercase()))?
    }

    fn chat(&self, server: &str, id: &str) -> Option<Chat<'a>> {
        let (source, session) = self.record(server, id)?;
        Chat::new(source, session)
    }

    fn family(&self, chat: Chat<'a>, include_parent: bool) -> Agents {
        let (server, client, _) = chat.source;
        let owner = Rc::new(Inspected {
            server: server.to_owned(),
            connection: client.connection_id(),
            id: chat.session.id.clone(),
            created_at: chat.session.created_at.clone(),
        });
        let (parent, cyclic_child) = self.lineage(chat);
        let mut children = Vec::new();
        let mut waiting = HashSet::new();
        for &(source, session) in self.sessions.values().flatten() {
            let Some((origin, id)) = parent_key(source.0, session) else {
                continue;
            };
            let child = origin == server && id.eq_ignore_ascii_case(&chat.session.id);
            let working = session.sidebar_state == "inProgress" && creator(session).is_some();
            if !child && !working {
                continue;
            }
            let Some(relative) = Chat::new(source, session) else {
                continue;
            };
            if cyclic_child == Some(relative.key()) {
                continue;
            }
            if working {
                waiting.insert((origin, id.to_ascii_lowercase()));
            }
            if child {
                let created = DateTime::parse_from_rfc3339(&session.created_at).ok();
                let agent = Agent::new(relative, owner.clone(), Relation::Child, self);
                children.push((created, agent));
            }
        }
        children.sort_by(|(a, left), (b, right)| {
            a.cmp(b)
                .then_with(|| left.route.server.cmp(&right.route.server))
                .then_with(|| left.route.id.cmp(&right.route.id))
        });
        let mut agents = Agents {
            parent: parent
                .filter(|_| include_parent)
                .map(|chat| Agent::new(chat, owner, Relation::Parent, self)),
            children: children.into_iter().map(|(_, agent)| agent).collect(),
            ..Default::default()
        };
        for agent in agents.parent.iter_mut().chain(&mut agents.children) {
            if agent.mark == Mark::Harness
                && waiting.contains(&(
                    agent.route.server.as_str(),
                    agent.route.id.to_ascii_lowercase(),
                ))
            {
                agent.mark = Mark::Waiting;
                if !agent.subtitle.is_empty() {
                    agent.subtitle.insert_str(0, " · ");
                }
                agent.subtitle.insert_str(0, "Waiting");
            }
        }
        agents
    }

    fn lineage(&self, chat: Chat<'a>) -> (Option<Chat<'a>>, Option<Key<'a>>) {
        let mut ancestors = HashSet::from([chat.key()]);
        let mut parent = None;
        let mut current = chat;
        while let Some((server, id)) = parent_key(current.source.0, current.session)
            && let Some(next) = self.chat(server, id)
        {
            if !ancestors.insert(next.key()) {
                if next.key() == chat.key() {
                    parent = None;
                }
                return (parent, Some(current.key()));
            }
            parent.get_or_insert(next);
            current = next;
        }
        (parent, None)
    }
}

impl<'a> Chat<'a> {
    fn key(self) -> Key<'a> {
        (self.source.0, &self.session.id)
    }
}

pub(super) fn creator(session: &Session) -> Option<Key<'_>> {
    session
        .created_by_agent_machine_id
        .as_deref()
        .zip(session.created_by_agent_id.as_deref())
        .filter(|(server, id)| !server.trim().is_empty() && !id.trim().is_empty())
}

fn parent_key<'a>(machine: &str, session: &'a Session) -> Option<Key<'a>> {
    if session.is_detached || session.is_archived {
        return None;
    }
    let fork = session
        .forked_from_agent_machine_id
        .as_deref()
        .zip(session.forked_from_agent_id.as_deref());
    let (server, id) = creator(session).or(fork)?;
    let same_chat = server == machine && id.eq_ignore_ascii_case(&session.id);
    (!same_chat).then_some((server, id))
}
