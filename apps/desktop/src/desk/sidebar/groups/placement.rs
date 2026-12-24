use super::{Group, Id, PendingRow, Source, repo};
use crate::profile::{Grouping, ServerState};
use desktop_core::navigation::{Machine, Project};
use std::collections::HashMap;

pub(super) struct MainGroups<'a> {
    state: &'a ServerState,
    grouping: Grouping,
    single_machine: bool,
    projects: HashMap<(&'a str, &'a str), &'a Project>,
    primary: HashMap<&'a str, (&'a str, &'a Project)>,
    list: Group<'a>,
    nested: Vec<Group<'a>>,
    index: HashMap<Id, usize>,
}

impl<'a> MainGroups<'a> {
    pub fn new(sources: &[Source<'a>], state: &'a ServerState, expand_all: bool) -> Self {
        let grouping = state.effective_grouping(sources.len());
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
            single_machine: sources.len() == 1,
            projects: HashMap::new(),
            primary: HashMap::new(),
            list,
            nested: Vec::new(),
            index: HashMap::new(),
        };
        if groups.grouping == Grouping::Project {
            for source in sources {
                groups.index_projects(source);
            }
        }
        groups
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
        self.group(source.machine, project, row.project_name.as_deref())
            .id
            .clone()
    }

    pub fn group(
        &mut self,
        machine: &Machine,
        project_id: Option<&str>,
        project_name: Option<&str>,
    ) -> &mut Group<'a> {
        let (id, title) = match (self.grouping, project_id) {
            (Grouping::Machine, _) => (Id::Machine(machine.id.clone()), machine.name.as_str()),
            (Grouping::Project, Some(id)) => {
                let project = self.projects.get(&(machine.id.as_str(), id)).copied();
                if let Some(key) = project.and_then(repo) {
                    (
                        Id::Project(format!("repo|{key}")),
                        self.primary[key].1.name.as_str(),
                    )
                } else {
                    let title = project
                        .map(|p| p.name.as_str())
                        .or(project_name.filter(|name| !name.is_empty()))
                        .unwrap_or("Unknown Project");
                    (Id::Project(format!("project|{}|{id}", machine.id)), title)
                }
            }
            _ => return &mut self.list,
        };
        let i = *self.index.entry(id.clone()).or_insert_with(|| {
            let mut group = Group::new(id, title, self.state);
            if self.single_machine && self.state.collapsed.contains(&group.id.order_key()) {
                group.closed = true;
            }
            self.nested.push(group);
            self.nested.len() - 1
        });
        &mut self.nested[i]
    }

    pub fn append(mut self, groups: &mut Vec<Group<'a>>, show_list: bool) {
        if show_list || !self.list.roots.is_empty() || !self.nested.is_empty() || self.list.closed {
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
                    .or_else(|| rank.get(&g.id.order_key()))
                    .copied()
                    .unwrap_or(usize::MAX)
            });
        }
        groups.extend(self.nested);
    }
}
