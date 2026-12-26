use super::{ChatMachines, ConnectionId, Context, Launcher, Menu, Purpose, Route, Task};
use anyhow::{Result, ensure};
use std::pin::pin;
use tokio::sync::watch;

fn belongs_to(catalog: &ChatMachines, machine: &str, connection: ConnectionId) -> bool {
    let mut rows = catalog.machines.iter().filter(|row| row.is_current);
    rows.next()
        .is_some_and(|row| row.id == machine && row.connection_id == Some(connection))
        && rows.next().is_none()
}

impl Launcher {
    pub(super) fn discover(&self, source: Route, cx: &mut Context<Self>) -> Task<()> {
        let cloud = self.fleet.cloud.clone();
        let peers = self
            .fleet
            .projects()
            .into_iter()
            .map(|(id, _, client)| (id, client))
            .collect();
        let id = source.machine.id.clone();
        let connection = source.client.connection_id();
        cx.spawn(async move |weak, cx| {
            let (tx, mut progress) = watch::channel(None);
            let mut loading = pin!(desktop_core::background(async move {
                source.verify().await?;
                let catalog =
                    ChatMachines::load_with_progress(source.client, cloud, peers, |catalog| {
                        if belongs_to(catalog, &id, connection) {
                            tx.send_replace(Some(catalog.clone()));
                        }
                    })
                    .await?;
                ensure!(
                    belongs_to(&catalog, &id, connection),
                    "The current machine changed."
                );
                Ok(catalog)
            }));
            let result = loop {
                tokio::select! {
                    biased;
                    result = &mut loading => break result,
                    Ok(()) = progress.changed() => {
                        let Some(catalog) = progress.borrow_and_update().clone() else { continue };
                        if weak.update(cx, |this, cx| {
                            this.fleet.catalog = catalog;
                            this.refresh_machine_picker(cx);
                            cx.notify();
                        }).is_err() {
                            return;
                        }
                    }
                }
            };
            let _ = weak.update(cx, |this, cx| {
                this.fleet.loading = None;
                this.accept_catalog(result, cx);
                this.refresh_machine_picker(cx);
                cx.notify();
            });
        })
    }

    fn accept_catalog(&mut self, result: Result<ChatMachines>, cx: &mut Context<Self>) {
        match result {
            Ok(catalog) => {
                self.fleet.catalog = catalog;
                if self
                    .fleet
                    .waiting
                    .as_ref()
                    .is_some_and(|pending| self.fleet.device(&pending.device).is_some())
                    && let Some(pending) = self.fleet.waiting.take()
                {
                    if self
                        .fleet
                        .catalog
                        .machine(&pending.machine)
                        .is_some_and(|item| {
                            item.is_available() && item.device_id.as_ref() == Some(&pending.device)
                        })
                    {
                        match pending.purpose {
                            Purpose::Switch => self.choose_machine(pending.machine, cx),
                            Purpose::SandboxHost => self.fleet.notice = None,
                        }
                    } else {
                        self.fleet.notice =
                            Some("The connected machine changed. Refresh the machine list.".into());
                    }
                }
            }
            Err(error) => {
                self.fleet.catalog = self.fleet.fallback(&self.draft.owner);
                if self.fleet.waiting.take().is_some()
                    || matches!(self.menu, Some(Menu::Machine(_)))
                    || self.draft.sandbox.is_some()
                {
                    self.fleet.notice = Some(error.to_string());
                }
            }
        }
    }
}
