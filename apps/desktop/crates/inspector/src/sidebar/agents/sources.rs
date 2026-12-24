use super::{Agent, Agents, Client, ConnectionId, Mark, Navigation, Session};
use chrono::DateTime;
use std::collections::{HashMap, HashSet};

pub(super) type Source<'a> = (&'a str, &'a Client, &'a Navigation);

impl Agents {
    pub(super) fn related(source: Source<'_>, id: Option<&str>) -> Self {
        let (server, client, nav) = source;
        let Some(chat) = id.and_then(|id| active_chat(nav, id)) else {
            return Self::default();
        };
        let owner = client.connection_id();
        let parent = parent_id(chat, server, server)
            .and_then(|id| nav.session(id))
            .and_then(|session| Agent::new(source, owner, session));
        family(server, owner, &chat.id, &[source], parent)
    }

    pub(super) fn across(server: &str, id: &str, sources: &[Source<'_>]) -> Self {
        let sources = unique_sources(sources);
        let Some(&(_, client, nav)) = sources.iter().find(|(name, _, _)| *name == server) else {
            return Self::default();
        };
        let Some(chat) = active_chat(nav, id) else {
            return Self::default();
        };
        family(server, client.connection_id(), &chat.id, &sources, None)
    }
}

fn unique_sources<'a>(sources: &[Source<'a>]) -> Vec<Source<'a>> {
    let mut names = HashMap::new();
    let mut connections = HashMap::new();
    for &(server, client, _) in sources {
        *names.entry(server).or_insert(0) += 1;
        *connections.entry(client.connection_id()).or_insert(0) += 1;
    }
    sources
        .iter()
        .copied()
        .filter(|&(server, client, _)| {
            !server.is_empty() && names[server] == 1 && connections[&client.connection_id()] == 1
        })
        .collect()
}

fn active_chat<'a>(nav: &'a Navigation, id: &str) -> Option<&'a Session> {
    nav.session(id)
        .filter(|s| !s.is_archived && !s.id.is_empty())
}

fn family(
    server: &str,
    owner: ConnectionId,
    id: &str,
    sources: &[Source<'_>],
    parent: Option<Agent>,
) -> Agents {
    let mut children = Vec::new();
    let mut waiting = HashSet::new();
    for &source in sources {
        let (machine, _, nav) = source;
        for session in &nav.sessions {
            if session.sidebar_state == "inProgress"
                && !session.is_archived
                && !session.is_detached
                && let Some((creator, origin)) = creator(session)
            {
                waiting.insert((origin, creator.to_ascii_lowercase()));
            }
            if parent_id(session, machine, server)
                .is_some_and(|parent| parent.eq_ignore_ascii_case(id))
                && let Some(agent) = Agent::new(source, owner, session)
            {
                let created = DateTime::parse_from_rfc3339(&session.created_at).ok();
                children.push((created, agent));
            }
        }
    }
    children.sort_by(|(a, left), (b, right)| {
        a.cmp(b)
            .then_with(|| left.route.server.cmp(&right.route.server))
            .then_with(|| left.route.id.cmp(&right.route.id))
    });
    let mut agents = Agents {
        parent,
        children: children.into_iter().map(|(_, agent)| agent).collect(),
        pending: None,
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

pub(super) fn creator(session: &Session) -> Option<(&str, &str)> {
    session
        .created_by_agent_id
        .as_deref()
        .zip(session.created_by_agent_machine_id.as_deref())
}

fn parent_id<'a>(session: &'a Session, machine: &str, server: &str) -> Option<&'a str> {
    if session.is_detached || session.is_archived {
        return None;
    }
    let fork = session
        .forked_from_agent_id
        .as_deref()
        .zip(session.forked_from_agent_machine_id.as_deref());
    let (id, origin) = creator(session).or(fork)?;
    let same_chat = origin == machine && id.eq_ignore_ascii_case(&session.id);
    (origin == server && !same_chat).then_some(id)
}
