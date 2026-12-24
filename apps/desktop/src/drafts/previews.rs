use super::Drafts;
use desktop_chat::staging::{DeviceFile, StagedFile};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex, Weak},
};
use tokio::sync::RwLock;
use uuid::Uuid;

type Active = HashMap<Uuid, Weak<RwLock<()>>>;

#[derive(Clone, Default)]
pub(super) struct Previews(Arc<Mutex<Active>>);

impl Previews {
    fn file(&self, id: Uuid) -> Arc<RwLock<()>> {
        let mut active = self.0.lock().unwrap_or_else(|error| error.into_inner());
        if let Some(lock) = active.get(&id).and_then(Weak::upgrade) {
            return lock;
        }
        active.retain(|_, lock| lock.strong_count() > 0);
        let lock = Arc::new(RwLock::new(()));
        active.insert(id, Arc::downgrade(&lock));
        lock
    }
}

impl Drafts {
    pub(crate) fn preview_file(&self, file: &StagedFile) -> Option<DeviceFile> {
        let lease = self.previews.file(file.id).try_read_owned().ok()?;
        let store = self.clone();
        file.checked_device(&self.attachments, move || {
            let _active = &lease;
            store.verify_attachments()
        })
    }

    pub(crate) async fn discard_file(&self, file: StagedFile) {
        let lease = self.previews.file(file.id).write_owned().await;
        let store = self.clone();
        let _ = tokio::task::spawn_blocking(move || {
            let _exclusive = lease;
            file.discard_if(&store.attachments, |id| store.may_discard_attachment(id));
        })
        .await;
    }
}
