use super::{Fleet, Registry};
use desktop_ui::project_defaults::{
    Catalog, OfflineCheckout, Overview, Status, checkout_route, repository_route,
};
use std::{collections::HashMap, rc::Rc};
use uuid::Uuid;

impl Registry {
    pub fn overview(&self, fleet: &Fleet, saving: Option<Uuid>) -> Overview {
        let mut overview = Overview::new();
        let offline = Rc::new(self.offline_checkouts(fleet));
        if !offline.is_empty() {
            for (host, _) in &fleet.online {
                if let Some((_, client)) = fleet.endpoint(host) {
                    overview.insert(client.connection_id(), offline.clone());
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
                let status = Rc::make_mut(overview.entry(client.connection_id()).or_default())
                    .entry(repository_route(&member.project.repository))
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

    fn offline_checkouts(&self, fleet: &Fleet) -> Catalog {
        let mut copies = HashMap::<String, Vec<OfflineCheckout>>::new();
        for machine in self.machines.iter().filter(|m| fleet.offline(&m.scope)) {
            let label = fleet.access.labels.get(&machine.scope.device);
            let name = label
                .map(|l| l.name.trim())
                .filter(|name| !name.is_empty() && !name.contains(char::is_control))
                .unwrap_or("Unavailable machine");
            let server = &machine.scope.owner.server;
            let mut add = |route: String, id: &str, title: &str, path: &str| {
                copies.entry(route).or_default().push(OfflineCheckout {
                    server: server.clone(),
                    project: id.to_owned(),
                    title: title.to_owned(),
                    path: path.to_owned(),
                    name: name.to_owned(),
                    icon: label.and_then(|l| l.icon.clone()),
                });
            };
            for p in &machine.inventory.projects {
                let title = if p.name.is_empty() {
                    p.repository
                        .rsplit('/')
                        .find(|s| !s.is_empty())
                        .unwrap_or("Project")
                } else {
                    &p.name
                };
                add(repository_route(&p.repository), &p.id, title, &p.path);
            }
            for p in &machine.inventory.folders {
                add(checkout_route(server, &p.id), &p.id, &p.name, &p.path);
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
                (
                    repo,
                    Status {
                        offline: rows.into(),
                        ..Status::default()
                    },
                )
            })
            .collect()
    }
}
