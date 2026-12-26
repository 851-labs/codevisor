use super::{Group, Id, Listing, PendingRow, SandboxGroup, Source, repo};
use crate::profile::{Grouping, ServerState};
use desktop_core::navigation::Project;
use std::collections::HashMap;

pub(super) struct MainGroups<'a> {
    state: &'a ServerState,
    pub(super) grouping: Grouping,
    single_machine: bool,
    profiles: HashMap<&'a str, Option<&'a SandboxGroup>>,
    projects: HashMap<(&'a str, &'a str), &'a Project>,
    primary: HashMap<&'a str, (&'a str, &'a Project)>,
    list: Group<'a>,
    nested: Vec<Group<'a>>,
    index: HashMap<Id, usize>,
}

impl<'a> MainGroups<'a> {
    pub fn new(
        sources: &[Source<'a>],
        state: &'a ServerState,
        expand_all: bool,
        saved: usize,
    ) -> Self {
        let machines = sources.len() + saved;
        let grouping = state.effective_grouping(machines);
        let title = match grouping {
            Grouping::Flat => "Workspaces",
            Grouping::Project => "Projects",
            Grouping::Machine => "Machines",
        };
        let list = Group::new(Id::List, title, state);
        let mut groups = Self {
            state,
            grouping: if list.closed && !expand_all {
                Grouping::Flat
            } else {
                grouping
            },
            single_machine: machines == 1,
            profiles: HashMap::new(),
            projects: HashMap::new(),
            primary: HashMap::new(),
            list,
            nested: Vec::new(),
            index: HashMap::new(),
        };
        match groups.grouping {
            Grouping::Machine => {
                for profile in sources.iter().filter_map(|source| source.sandbox) {
                    groups.index_profile(profile);
                }
            }
            Grouping::Project => {
                for source in sources {
                    groups.index_projects(source);
                }
            }
            Grouping::Flat => {}
        }
        groups
    }

    fn index_profile(&mut self, profile: &'a SandboxGroup) {
        let known = self
            .profiles
            .entry(&profile.profile_id)
            .or_insert(Some(profile));
        if *known != Some(profile) {
            *known = None;
        }
    }

    fn index_projects(&mut self, source: &Source<'a>) {
        let server = source.machine.id.as_str();
        for project in &source.nav.projects {
            self.projects.insert((server, &project.id), project);
            let Some(key) = repo(project) else {
                continue;
            };
            let primary = self.primary.entry(key).or_insert((server, project));
            let (other, current) = *primary;
            if (&project.created_at, server, &project.id)
                < (&current.created_at, other, &current.id)
            {
                *primary = (server, project);
            }
        }
    }

    pub fn pending_group(&mut self, source: &Source<'a>, row: &PendingRow) -> Id {
        let project = row.project.as_deref().map(|id| {
            if self.grouping != Grouping::Project
                || self.projects.contains_key(&(row.server.as_str(), id))
            {
                return id;
            }
            source
                .nav
                .project(id)
                .map_or(id, |project| project.id.as_str())
        });
        self.group(source, project, row.project_name.as_deref())
            .id
            .clone()
    }

    pub fn group(
        &mut self,
        source: &Source<'a>,
        project_id: Option<&str>,
        project_name: Option<&str>,
    ) -> &mut Group<'a> {
        let machine = source.machine;
        let sandbox = source.sandbox.and_then(|profile| {
            self.profiles
                .get(profile.profile_id.as_str())
                .copied()
                .flatten()
        });
        let (id, title) = match (self.grouping, project_id) {
            (Grouping::Machine, _) => match sandbox {
                Some(profile) => (
                    Id::SandboxProfile(profile.profile_id.clone()),
                    profile.name.as_str(),
                ),
                None => (Id::Machine(machine.id.clone()), machine.name.as_str()),
            },
            (Grouping::Project, Some(id)) => {
                let project = self.projects.get(&(machine.id.as_str(), id)).copied();
                return self.project_group(
                    &machine.id,
                    id,
                    project.map(|p| p.name.as_str()).or(project_name),
                    project.and_then(repo),
                );
            }
            _ => return &mut self.list,
        };
        self.nested_group(id, title, sandbox)
    }

    pub(super) fn saved_group(
        &mut self,
        offer: &super::Offer,
        row: &crate::profile::sidebar::workspaces::Row,
        repo: Option<&str>,
    ) -> &mut Group<'a> {
        let server = &offer.owner().server;
        match self.grouping {
            Grouping::Flat => &mut self.list,
            Grouping::Machine => {
                self.nested_group(Id::Machine(server.clone()), &offer.machine, None)
            }
            Grouping::Project => {
                self.project_group(server, &row.project, Some(&row.project_name), repo)
            }
        }
    }

    fn project_group(
        &mut self,
        server: &str,
        project: &str,
        title: Option<&str>,
        repo: Option<&str>,
    ) -> &mut Group<'a> {
        let fallback = title
            .filter(|title| !title.is_empty())
            .unwrap_or("Unknown Project");
        let (key, title) = if let Some(repo) = repo {
            let title = self
                .primary
                .get(repo)
                .map_or(fallback, |(_, p)| p.name.as_str());
            (format!("repo|{repo}"), title)
        } else {
            (format!("project|{server}|{project}"), fallback)
        };
        self.nested_group(Id::Project(key), title, None)
    }

    fn nested_group(
        &mut self,
        id: Id,
        title: &str,
        sandbox: Option<&'a SandboxGroup>,
    ) -> &mut Group<'a> {
        let i = *self.index.entry(id.clone()).or_insert_with(|| {
            let mut group = Group::new(id, title, self.state);
            group.sandbox = sandbox;
            if self.single_machine && self.state.collapsed.contains(&group.id.order_key()) {
                group.closed = true;
            }
            self.nested.push(group);
            self.nested.len() - 1
        });
        &mut self.nested[i]
    }

    pub fn append(mut self, groups: &mut Vec<Group<'a>>, show_list: bool) {
        if show_list
            || !self.list.roots.is_empty()
            || !self.list.saved.is_empty()
            || !self.nested.is_empty()
            || self.list.closed
        {
            groups.push(self.list);
        }
        if !self.state.group_order.is_empty() {
            let rank: HashMap<_, _> = self
                .state
                .group_order
                .iter()
                .enumerate()
                .map(|(i, g)| (g, i))
                .collect();
            self.nested.sort_by_cached_key(|g| {
                rank.get(&g.id.key())
                    .or_else(|| rank.get(&g.id.previous_order_key()))
                    .copied()
                    .unwrap_or(usize::MAX)
            });
        }
        groups.extend(self.nested);
    }
}

impl Listing<'_> {
    pub(in crate::desk::sidebar) fn names_machine(&self, group: &Group<'_>) -> bool {
        match group.id {
            Id::Machine(_) => return true,
            Id::SandboxProfile(_) => {}
            _ => return false,
        }
        let pending = self.pending.get(&group.id).into_iter().flatten();
        let mut servers = group
            .roots
            .iter()
            .map(|ws| &ws.server_id)
            .chain(pending.map(|row| &row.server));
        servers
            .next()
            .is_some_and(|first| servers.all(|id| id == first))
    }
}
