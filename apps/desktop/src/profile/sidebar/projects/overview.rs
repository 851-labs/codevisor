use super::{Fleet, Registry};
use desktop_ui::project_defaults::{OfflineCheckout, Overview};
use std::{collections::HashMap, rc::Rc};
use uuid::Uuid;

impl Registry {
    pub fn overview(&self, fleet: &Fleet, saving: Option<Uuid>) -> Overview {
        let mut overview = Overview::new();
        let offline = self.offline_checkouts(fleet);
        for machine in self.machines.iter() {
            let Some((_, client)) = fleet.endpoint(&machine.scope) else {
                continue;
            };
            for project in &machine.projects {
                if let Some(rows) = offline.get(project.repository.as_str()) {
                    overview
                        .entry(client.connection_id())
                        .or_default()
                        .entry(project.repository.clone())
                        .or_default()
                        .offline = rows.clone();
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

    fn offline_checkouts(&self, fleet: &Fleet) -> HashMap<&str, Rc<[OfflineCheckout]>> {
        let mut copies = HashMap::<&str, Vec<OfflineCheckout>>::new();
        for machine in self.machines.iter().filter(|m| fleet.offline(&m.scope)) {
            let label = fleet.access.labels.get(&machine.scope.device);
            let name = label
                .map(|l| l.name.trim())
                .filter(|name| !name.is_empty() && !name.contains(char::is_control))
                .unwrap_or("Unavailable machine");
            for p in &machine.projects {
                copies
                    .entry(&p.repository)
                    .or_default()
                    .push(OfflineCheckout {
                        server: machine.scope.owner.server.clone(),
                        project: p.id.clone(),
                        path: p.path.clone(),
                        name: name.to_owned(),
                        icon: label.and_then(|l| l.icon.clone()),
                    });
            }
        }
        copies
            .into_iter()
            .map(|(repo, mut rows)| {
                rows.sort_by(|a, b| {
                    (&a.name, &a.path, &a.server, &a.project)
                        .cmp(&(&b.name, &b.path, &b.server, &b.project))
                });
                rows.dedup_by(|a, b| a.server == b.server && a.path == b.path);
                (repo, rows.into())
            })
            .collect()
    }
}
