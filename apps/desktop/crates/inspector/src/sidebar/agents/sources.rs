use super::{
    Agent, Agents, Bots, Chat, Client, ConnectionId, Family, Inspected, Mark, Navigation, Relation,
    Session,
    index::{Id, Index, folded},
};
use chrono::DateTime;
use std::{collections::HashMap, rc::Rc};

pub(super) type Source<'a> = (&'a str, &'a Client, &'a Navigation);
type Key<'a> = (&'a str, &'a str);

struct Node<'a> {
    chat: Chat<'a>,
    parent: Option<usize>,
    children: Vec<usize>,
    waiting: bool,
}

pub(super) struct Sources<'a, 'b> {
    servers: HashMap<ConnectionId, &'a str>,
    sessions: HashMap<&'a str, HashMap<Id<'a>, usize>>,
    nodes: Vec<Node<'a>>,
    owners: HashMap<(ConnectionId, Id<'a>), Option<Chat<'a>>>,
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
    let Some(index) = sources.find(server, id) else {
        return (Agents::default(), None);
    };
    let (_, client, nav) = sources.nodes[index].chat.source;
    if inspected.is_some_and(|owner| owner != client.connection_id()) {
        return (Agents::default(), None);
    }
    let family = sources.family(index, inspected.is_some());
    (
        Agents {
            parent: family.parent,
            children: family.children,
            ..Default::default()
        },
        Some(nav),
    )
}

impl<'a, 'b> Sources<'a, 'b> {
    pub(super) fn new(sources: &[Source<'a>], bots: &'b Bots) -> Self {
        #[cfg(test)]
        super::tests::count(|cost| cost.fleets += 1);
        let mut names = HashMap::new();
        let mut connections = HashMap::new();
        for &(server, client, _) in sources {
            *names.entry(server).or_insert(0) += 1;
            *connections.entry(client.connection_id()).or_insert(0) += 1;
        }
        let mut fleet = Self {
            servers: HashMap::new(),
            sessions: HashMap::new(),
            nodes: Vec::new(),
            owners: HashMap::new(),
            bots,
        };
        for &source in sources {
            let (server, client, _) = source;
            if !server.trim().is_empty()
                && names[server] == 1
                && connections[&client.connection_id()] == 1
            {
                fleet.add(source);
            }
        }
        fleet.link();
        fleet
    }

    fn add(&mut self, source: Source<'a>) {
        let (server, client, nav) = source;
        let connection = client.connection_id();
        self.servers.insert(connection, server);
        let mut index = Index::new(nav);
        let records = std::mem::take(&mut index.sessions);
        self.nodes.reserve(records.len());
        let mut sessions = HashMap::with_capacity(records.len());
        for (id, record) in records {
            let Some(session) = record else { continue };
            let chat = index.chat(source, session);
            if let Some(unique) = self.bots.unique(connection, &session.id) {
                self.owners
                    .entry((connection, folded(&session.project_id)))
                    .and_modify(|owner| *owner = None)
                    .or_insert(chat.filter(|_| unique));
            }
            if let Some(chat) = chat {
                sessions.insert(id, self.nodes.len());
                self.nodes.push(Node {
                    chat,
                    parent: None,
                    children: Vec::new(),
                    waiting: false,
                });
            }
        }
        self.sessions.insert(server, sessions);
    }

    pub(super) fn bot(&self, chat: Chat<'_>) -> Option<Option<Chat<'a>>> {
        self.owners
            .get(&(
                chat.source.1.connection_id(),
                folded(&chat.session.project_id),
            ))
            .copied()
    }

    fn find(&self, server: &str, id: &str) -> Option<usize> {
        self.sessions.get(server)?.get(folded(id).as_ref()).copied()
    }

    pub(super) fn target(&self, connection: ConnectionId, id: &str) -> Option<usize> {
        self.find(self.servers.get(&connection)?, id)
    }

    fn link(&mut self) {
        let mut counts = vec![0usize; self.nodes.len()];
        for child in 0..self.nodes.len() {
            #[cfg(test)]
            super::tests::count(|cost| cost.links += 1);
            let chat = self.nodes[child].chat;
            if let Some((server, id)) = parent_key(chat.source.0, chat.session)
                && let Some(parent) = self.find(server, id)
            {
                self.nodes[child].parent = Some(parent);
                counts[parent] += 1;
            }
        }
        self.link_acyclic_children(counts);
    }

    fn link_acyclic_children(&mut self, mut counts: Vec<usize>) {
        let mut leaves: Vec<_> = (0..counts.len()).filter(|&i| counts[i] == 0).collect();
        while let Some(leaf) = leaves.pop() {
            if let Some(parent) = self.nodes[leaf].parent {
                let session = self.nodes[leaf].chat.session;
                self.nodes[parent].children.push(leaf);
                self.nodes[parent].waiting |=
                    session.display_state() == "inProgress" && creator(session).is_some();
                counts[parent] -= 1;
                if counts[parent] == 0 {
                    leaves.push(parent);
                }
            }
        }
        for (node, remaining_children) in self.nodes.iter_mut().zip(counts) {
            if remaining_children != 0 {
                node.parent = None;
            }
        }
    }

    pub(super) fn family(&self, index: usize, include_parent: bool) -> Family {
        #[cfg(test)]
        super::tests::count(|cost| cost.families += 1);
        let node = &self.nodes[index];
        let chat = node.chat;
        let (server, client, _) = chat.source;
        let owner = Rc::new(Inspected {
            server: server.to_owned(),
            connection: client.connection_id(),
            id: chat.session.id.clone(),
            created_at: chat.session.created_at.clone(),
        });
        let parent = node
            .parent
            .filter(|_| include_parent)
            .map(|parent| self.agent(parent, &owner, Relation::Parent));
        let mut children: Vec<_> = node
            .children
            .iter()
            .map(|&child| {
                #[cfg(test)]
                super::tests::count(|cost| cost.children += 1);
                let agent = self.agent(child, &owner, Relation::Child);
                let created = DateTime::parse_from_rfc3339(&agent.route.created_at).ok();
                (created, agent)
            })
            .collect();
        children.sort_by(|(a, left), (b, right)| {
            a.cmp(b)
                .then_with(|| left.route.server.cmp(&right.route.server))
                .then_with(|| left.route.id.cmp(&right.route.id))
        });
        Family {
            owner,
            parent,
            children: children.into_iter().map(|(_, agent)| agent).collect(),
        }
    }

    fn agent(&self, index: usize, owner: &Rc<Inspected>, relation: Relation) -> Agent {
        let node = &self.nodes[index];
        let mut agent = Agent::new(node.chat, owner.clone(), relation, self);
        if node.waiting && agent.mark == Mark::Harness {
            agent.mark = Mark::Waiting;
            if !agent.subtitle.is_empty() {
                agent.subtitle.insert_str(0, " · ");
            }
            agent.subtitle.insert_str(0, "Waiting");
        }
        agent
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
