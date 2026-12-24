use super::Bot;
use anyhow::{Result, ensure};
use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
};
use uuid::Uuid;

#[derive(Clone, Eq, Hash, PartialEq)]
pub(super) enum Id {
    Uuid(Uuid),
    Text(Arc<str>),
}

impl Id {
    pub(super) fn new(value: &str) -> Self {
        if value.len() == 36
            && let Ok(id) = Uuid::try_parse(value)
        {
            return Self::Uuid(id);
        }
        Self::Text(value.to_ascii_lowercase().into())
    }
}

#[derive(Default, PartialEq)]
pub(super) struct Ownership {
    machines: HashSet<Arc<str>>,
    sessions: HashMap<Id, Option<Claim>>,
    workspaces: HashMap<Id, Option<Claim>>,
    main_sessions: HashMap<Id, Option<Id>>,
}

#[derive(PartialEq)]
struct Claim {
    machine: Option<Arc<str>>,
    target: Option<Id>,
}

impl Claim {
    fn matches(&self, machine: &str, target: &Id) -> bool {
        self.machine.as_deref().is_none_or(|id| id == machine)
            && self.target.as_ref().is_none_or(|id| id == target)
    }
}

impl Ownership {
    pub(super) fn new(sessions: usize, workspaces: usize) -> Self {
        Self {
            sessions: HashMap::with_capacity(sessions),
            workspaces: HashMap::with_capacity(workspaces),
            main_sessions: HashMap::with_capacity(workspaces),
            machines: HashSet::new(),
        }
    }

    pub(super) fn session(
        &mut self,
        id: &str,
        server: Option<&str>,
        workspace: Option<&str>,
    ) -> Id {
        let id = Id::new(id);
        let claim = self.claim(server, workspace);
        record(&mut self.sessions, id.clone(), claim);
        id
    }

    pub(super) fn workspace(&mut self, id: &str, server: Option<&str>, main: Option<&str>) -> Id {
        let id = Id::new(id);
        let claim = self.claim(server, main);
        if let Some(session) = &claim.target {
            record(&mut self.main_sessions, session.clone(), id.clone());
        }
        record(&mut self.workspaces, id.clone(), claim);
        id
    }

    pub(super) fn verify(&self, machine: &str, bots: &[Bot]) -> Result<()> {
        for bot in bots {
            let session = Id::new(&bot.session_id);
            let home = Id::new(&bot.workspace_id);
            if let Some(claim) = self.sessions.get(&session) {
                ensure!(
                    claim
                        .as_ref()
                        .is_some_and(|row| row.matches(machine, &home)),
                    "The bot session no longer matches this machine."
                );
            }
            if let Some(owner) = self.main_sessions.get(&session) {
                ensure!(
                    owner.as_ref() == Some(&home),
                    "A different workspace claimed this bot session."
                );
            }
            if let Some(claim) = self.workspaces.get(&home) {
                ensure!(
                    claim
                        .as_ref()
                        .is_some_and(|row| row.matches(machine, &session)),
                    "The bot workspace no longer matches this machine."
                );
            }
        }
        Ok(())
    }

    fn claim(&mut self, server: Option<&str>, target: Option<&str>) -> Claim {
        let machine = server.map(|server| {
            if let Some(machine) = self.machines.get(server) {
                return machine.clone();
            }
            let machine: Arc<str> = server.into();
            self.machines.insert(machine.clone());
            machine
        });
        Claim {
            machine,
            target: target.map(Id::new),
        }
    }
}

fn record<T>(rows: &mut HashMap<Id, Option<T>>, id: Id, value: T) {
    rows.entry(id)
        .and_modify(|row| *row = None)
        .or_insert(Some(value));
}
