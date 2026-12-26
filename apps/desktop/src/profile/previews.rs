mod access;
mod disk;
mod library;
mod worker;
pub(super) use disk::preflight;
#[cfg(test)]
mod tests;

use super::{Directory, sidebar::Owner};
use access::{Access, Change};
use anyhow::{Result, anyhow};
use desktop_account::MachineAccess;
use desktop_core::{Client, ConnectionId};
use desktop_settings::PreviewStatus;
use desktop_transcript::{PreviewKind, PreviewStorage, SavedPreview};
use gpui::{App, Context};
use std::{
    rc::Rc,
    sync::{
        Arc, Mutex, Weak,
        atomic::{AtomicBool, Ordering},
    },
};
use tokio::sync::{OwnedSemaphorePermit, Semaphore, mpsc, oneshot, watch};

type Receipt = oneshot::Sender<Result<()>>;
enum Command {
    Enable,
    Clear(Option<Receipt>),
    Forget(Change),
    Load(
        Access,
        String,
        PreviewKind,
        oneshot::Sender<Option<SavedPreview>>,
    ),
    Save(
        Access,
        String,
        PreviewKind,
        Arc<SavedPreview>,
        OwnedSemaphorePermit,
    ),
}

pub(crate) struct Storage {
    commands: mpsc::UnboundedSender<Command>,
    status: watch::Receiver<PreviewStatus>,
    enabled: Arc<AtomicBool>,
    grants: Mutex<Vec<Weak<Grant>>>,
    space: Arc<Semaphore>,
}

struct Grant {
    access: Access,
    connection: ConnectionId,
    valid: AtomicBool,
    committed: AtomicBool,
}

#[derive(Clone, Copy)]
pub(crate) enum Remembered {
    Saved(uuid::Uuid),
    Saving(uuid::Uuid),
}

impl Remembered {
    fn id(self) -> uuid::Uuid {
        match self {
            Self::Saving(id) | Self::Saved(id) => id,
        }
    }
}

struct Binding {
    grant: Arc<Grant>,
    enabled: Arc<AtomicBool>,
    commands: mpsc::WeakUnboundedSender<Command>,
    space: Arc<Semaphore>,
}

impl Storage {
    pub(super) fn start(
        directory: Directory,
        enabled: bool,
    ) -> (Self, tokio::task::JoinHandle<()>) {
        let (commands, rx) = mpsc::unbounded_channel();
        let (tx, status) = watch::channel(PreviewStatus::Off);
        let worker = desktop_core::spawn(worker::run(directory, enabled, rx, tx));
        (
            Self {
                commands,
                status,
                enabled: Arc::new(AtomicBool::new(enabled)),
                grants: Mutex::default(),
                space: Arc::new(Semaphore::new(32)),
            },
            worker,
        )
    }

    pub(crate) fn observe<T: 'static>(&self, cx: &mut Context<T>) {
        let mut rx = self.status.clone();
        cx.set_global(*rx.borrow_and_update());
        cx.spawn(async move |weak, cx| {
            while rx.changed().await.is_ok() {
                let status = *rx.borrow_and_update();
                if weak.update(cx, |_, cx| cx.set_global(status)).is_err() {
                    break;
                }
            }
        })
        .detach();
    }

    pub(super) fn set_enabled(&self, enabled: bool) {
        if self.enabled.swap(enabled, Ordering::AcqRel) != enabled {
            let _ = self.commands.send(if enabled {
                Command::Enable
            } else {
                Command::Clear(None)
            });
        }
    }

    pub(crate) fn clear(&self) -> impl Future<Output = Result<()>> + use<> {
        self.enabled.store(false, Ordering::Release);
        let (tx, rx) = oneshot::channel();
        let _ = self.commands.send(Command::Clear(Some(tx)));
        async move { rx.await.map_err(|_| anyhow!("Preview cleanup stopped"))? }
    }

    pub(crate) fn bind(
        &self,
        client: &Client,
        owner: &Owner,
        remembered: Option<Remembered>,
        machines: Option<&MachineAccess>,
        cx: &mut App,
    ) -> Option<Rc<dyn PreviewStorage>> {
        if client.is_runner() {
            return None;
        }
        let access = Access::verified(
            owner,
            client.verified_server_id(),
            remembered.map(Remembered::id),
            machines,
        )?;
        self.revoke(Change::Replaced(access.clone()), cx);
        let committed = !matches!(remembered, Some(Remembered::Saving(_)));
        Some(self.grant(access, client.connection_id(), committed))
    }

    fn grant(&self, access: Access, connection: ConnectionId, committed: bool) -> Rc<Binding> {
        let grant = Arc::new(Grant {
            access,
            connection,
            valid: AtomicBool::new(true),
            committed: AtomicBool::new(committed),
        });
        self.grants.lock().unwrap().push(Arc::downgrade(&grant));
        Rc::new(Binding {
            grant,
            enabled: self.enabled.clone(),
            commands: self.commands.downgrade(),
            space: self.space.clone(),
        })
    }

    pub(crate) fn committed(&self, origin: &str, id: uuid::Uuid) -> Option<ConnectionId> {
        let grants = self.grants.lock().unwrap();
        let grant = grants.iter().filter_map(Weak::upgrade).find(|grant| {
            grant.valid.load(Ordering::Acquire) && grant.access.remembered(origin, id)
        })?;
        (!grant.committed.swap(true, Ordering::AcqRel)).then_some(grant.connection)
    }

    pub(crate) fn forget_direct(&self, origin: &str, cx: &mut App) {
        self.revoke(Change::Direct(origin.to_string()), cx);
    }

    pub(crate) fn revalidate(
        &self,
        previous: Option<&MachineAccess>,
        machines: &MachineAccess,
        cx: &mut App,
    ) {
        for device in revoked_devices(previous, machines) {
            self.forget_device(device, cx);
        }
    }

    pub(crate) fn forget_device(&self, device: &str, cx: &mut App) {
        self.revoke(Change::Device(device.to_string()), cx);
    }

    pub(crate) fn forget_owner(&self, owner: &Owner, cx: &mut App) {
        self.revoke(Change::Owner(owner.clone()), cx);
    }

    fn revoke(&self, change: Change, cx: &mut App) {
        for id in self.invalidate(&change) {
            desktop_transcript::clear_connection_previews(id, cx);
        }
        if self.enabled.load(Ordering::Acquire) {
            let _ = self.commands.send(Command::Forget(change));
        }
    }

    fn invalidate(&self, change: &Change) -> Vec<ConnectionId> {
        let mut revoked = Vec::new();
        self.grants.lock().unwrap().retain(|entry| {
            let Some(grant) = entry.upgrade() else {
                return false;
            };
            if change.removes(&grant.access, "") {
                grant.valid.store(false, Ordering::Release);
                revoked.push(grant.connection);
                return false;
            }
            true
        });
        revoked
    }
}

impl Binding {
    fn send(&self, command: Command) -> Option<()> {
        if !self.enabled.load(Ordering::Acquire)
            || !self.grant.valid.load(Ordering::Acquire)
            || !self.grant.committed.load(Ordering::Acquire)
        {
            return None;
        }
        self.commands.upgrade()?.send(command).ok()
    }
}

impl PreviewStorage for Binding {
    fn load(
        &self,
        session: &str,
        kind: PreviewKind,
    ) -> Option<oneshot::Receiver<Option<SavedPreview>>> {
        let (tx, rx) = oneshot::channel();
        self.send(Command::Load(
            self.grant.access.clone(),
            session.into(),
            kind,
            tx,
        ))?;
        Some(rx)
    }

    fn save(&self, session: &str, kind: PreviewKind, snapshot: Arc<SavedPreview>) {
        if snapshot.is_empty() || !snapshot.is_valid() {
            self.forget(Some(session));
            return;
        }
        if self.enabled.load(Ordering::Acquire)
            && let Ok(space) = self.space.clone().try_acquire_owned()
        {
            self.send(Command::Save(
                self.grant.access.clone(),
                session.into(),
                kind,
                snapshot,
                space,
            ));
        }
    }

    fn forget(&self, session: Option<&str>) {
        let _ = self.send(Command::Forget(Change::Session(
            self.grant.access.clone(),
            session.map(str::to_owned),
        )));
        if session.is_none() {
            self.grant.valid.store(false, Ordering::Release);
        }
    }
}

fn revoked_devices<'a>(
    previous: Option<&'a MachineAccess>,
    current: &'a MachineAccess,
) -> impl Iterator<Item = &'a str> {
    let removed = previous
        .into_iter()
        .flat_map(|old| &old.verified_keys)
        .filter(|(id, key)| {
            current.verified_keys.get(*id) != Some(*key) && !current.changed_keys.contains(*id)
        })
        .map(|(id, _)| id);
    current
        .changed_keys
        .iter()
        .chain(removed)
        .map(String::as_str)
}
