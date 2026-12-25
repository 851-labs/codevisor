use super::{Fleet, Registry};
use desktop_ui::project_defaults::Overview;
use std::collections::HashSet;
use uuid::Uuid;

impl Registry {
    pub fn overview(&self, fleet: &Fleet, saving: Option<Uuid>) -> Overview {
        let mut overview = Overview::new();
        let offline = self
            .machines
            .iter()
            .filter(|machine| {
                fleet.allows(&machine.scope) && fleet.endpoint(&machine.scope).is_none()
            })
            .flat_map(|machine| machine.projects.iter().map(|p| p.repository.as_str()))
            .collect::<HashSet<_>>();
        for machine in self.machines.iter() {
            let Some((_, client)) = fleet.endpoint(&machine.scope) else {
                continue;
            };
            for project in &machine.projects {
                if offline.contains(project.repository.as_str()) {
                    overview
                        .entry(client.connection_id())
                        .or_default()
                        .entry(project.repository.clone())
                        .or_default()
                        .offline = true;
                }
            }
        }
        for job in self.pending.iter() {
            if !fleet.allows(&job.from.host) || !fleet.allows(&job.to.host) {
                continue;
            }
            for member in [&job.from, &job.to] {
                let Some((_, client)) = fleet.endpoint(&member.host) else {
                    continue;
                };
                let status = overview
                    .entry(client.connection_id())
                    .or_default()
                    .entry(member.project.repository.clone())
                    .or_default();
                if job.conflict {
                    status.conflicts.push(job.id.as_u128());
                } else {
                    status.waiting.push(job.id.as_u128());
                    status.saving |= saving == Some(job.id);
                }
            }
        }
        overview
    }
}
