use super::Shell;
use desktop_core::ConnectionId;
use desktop_machines::{CloudArchive, CloudSession};
use gpui::{Context, Task};
use std::{rc::Rc, time::Duration};

#[derive(Default)]
pub(super) struct Catalog {
    session: Option<CloudSession>,
    peers: Vec<ConnectionId>,
    records: Rc<[CloudArchive]>,
    pending: Option<Task<()>>,
    timer: Option<Task<()>>,
    dirty: bool,
}

impl Catalog {
    pub(super) fn invalidate(&mut self) {
        self.dirty = true;
    }
}

impl Shell {
    pub(super) fn configure_archives(&mut self, cx: &mut Context<Self>) {
        let peers = self
            .desks
            .iter()
            .filter_map(|server| {
                let desk = server.desk.read(cx);
                desk.can_connect_draft()
                    .then(|| desk.connected_client().connection_id())
            })
            .collect::<Vec<_>>();
        let current = self
            .cloud
            .as_ref()
            .filter(|_| !self.resetting && !peers.is_empty())
            .map(|account| &account.machines);
        let catalog = &mut self.machines.archives;
        if !matches!((&catalog.session, current), (Some(old), Some(next)) if old.same_login(next)) {
            *catalog = Catalog {
                session: current.cloned(),
                ..Default::default()
            };
        }
        let reload = current.is_some() && (catalog.dirty || catalog.peers != peers);
        catalog.peers = peers;
        self.publish_archives(cx);
        if reload {
            self.check_cloud_archives(cx);
        }
    }

    pub(in crate::shell) fn check_cloud_archives(&mut self, cx: &mut Context<Self>) {
        let catalog = &mut self.machines.archives;
        let Some(session) = catalog.session.clone().filter(|_| !self.resetting) else {
            return;
        };
        if catalog.pending.is_some() {
            catalog.invalidate();
            return;
        }
        catalog.timer = None;
        catalog.dirty = false;
        let reader = session.clone();
        catalog.pending = Some(desktop_ui::run(
            cx,
            async move { reader.archived_workspaces().await },
            move |shell, result, cx| {
                let catalog = &mut shell.machines.archives;
                if !catalog
                    .session
                    .as_ref()
                    .is_some_and(|current| current.same_login(&session))
                {
                    return;
                }
                catalog.pending = None;
                if shell.resetting {
                    return;
                }
                if catalog.dirty {
                    shell.check_cloud_archives(cx);
                    return;
                }
                let seconds = match result {
                    Ok(records) => {
                        catalog.records = records.into();
                        300
                    }
                    Err(_) => 60,
                };
                catalog.timer = Some(cx.spawn(async move |weak, cx| {
                    cx.background_executor()
                        .timer(Duration::from_secs(seconds))
                        .await;
                    let _ = weak.update(cx, |shell, cx| shell.check_cloud_archives(cx));
                }));
                shell.publish_archives(cx);
            },
        ));
    }

    fn publish_archives(&self, cx: &mut Context<Self>) {
        for server in &self.desks {
            let records = &self.machines.archives.records;
            server
                .desk
                .update(cx, |desk, cx| desk.set_cloud_archives(records, cx));
        }
    }
}
