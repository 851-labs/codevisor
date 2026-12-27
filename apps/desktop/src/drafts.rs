mod attachments;
pub(crate) use attachments::attachment_scope;
mod chat;
mod finish;
pub(crate) use chat::chat_storage;
pub(crate) use finish::{CompletedLaunch, LaunchSource};
mod outbox;
mod paths;
mod pending;
#[cfg(test)]
mod pending_tests;
mod previews;
mod recovery;
mod side;
mod wake;
pub(crate) use side::{local_session, side_storage};
pub(crate) use wake::SuspendedChat;
#[cfg(test)]
mod recovery_tests;

use crate::{launch::LaunchDraft, profile};
use anyhow::Result;
use desktop_chat::ComposerDraft;
pub use recovery::clear_backups;
use serde::{Deserialize, Serialize};
#[cfg(test)]
use std::path::Path;
use std::{collections::BTreeMap, path::PathBuf, time::Duration};
use tokio::{sync::watch, task::JoinHandle};

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct MachineDrafts {
    home: Option<LaunchDraft>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pending: BTreeMap<String, Vec<pending::Submission>>,
    panes: BTreeMap<String, LaunchDraft>,
    chats: BTreeMap<String, ComposerDraft>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    outboxes: BTreeMap<String, BTreeMap<String, desktop_chat::OutboxSnapshot>>,
}

type Database = BTreeMap<String, MachineDrafts>;

const DATABASE: &str = "drafts.json";
const ATTACHMENTS: &str = "attachments";

#[derive(Default)]
struct Pending {
    generation: u64,
    revision: u64,
    data: Database,
    flush: bool,
}

#[derive(Clone)]
pub struct Drafts {
    generation: u64,
    pending: watch::Sender<Pending>,
    receipts: Option<profile::Receipts>,
    profile: profile::Directory,
    pub attachments: PathBuf,
    previews: previews::Previews,
}

impl Drafts {
    #[cfg(test)]
    pub fn load(directory: &Path) -> Result<(Self, JoinHandle<()>)> {
        Self::open(profile::Directory::for_draft_test(directory)?)
    }

    pub(crate) fn open(profile: profile::Directory) -> Result<(Self, JoinHandle<()>)> {
        let root = profile.checked()?;
        let attachments = root.join(ATTACHMENTS);
        let data = recovery::load(root)?;
        let (pending, receiver) = watch::channel(Pending {
            data,
            ..Default::default()
        });
        let receipts = profile::Receipts::default();
        receipts.record(0, true);
        let writer = desktop_core::spawn(persist(profile.clone(), receiver, receipts.clone()));
        Ok((
            Self {
                generation: 0,
                pending,
                receipts: Some(receipts),
                profile,
                attachments,
                previews: Default::default(),
            },
            writer,
        ))
    }

    #[cfg(feature = "ui-frames")]
    pub(crate) fn isolate_for_frame(&mut self) {
        self.pending = watch::channel(Pending::default()).0;
        self.generation = 0;
        self.previews = Default::default();
        self.receipts = None;
    }

    pub(crate) fn memory_only(&self) -> bool {
        self.receipts.is_none()
    }

    pub fn launcher(&self, machine: &str, pane: Option<&str>) -> Option<LaunchDraft> {
        let saved = self.pending.borrow();
        if saved.generation != self.generation {
            return None;
        }
        let drafts = saved.data.get(machine)?;
        match pane {
            Some(id) => drafts.panes.get(id).cloned(),
            None => drafts.home.clone(),
        }
    }

    pub fn save_launcher(&self, machine: &str, pane: Option<&str>, draft: Option<LaunchDraft>) {
        self.pending.send_if_modified(|pending| {
            if pending.generation != self.generation {
                return false;
            }
            let machine = pending.data.entry(machine.to_owned()).or_default();
            let clear = draft.is_none();
            let previous = match (pane, &draft) {
                (Some(id), Some(value)) => machine.panes.insert(id.into(), value.clone()),
                (Some(id), None) => machine.panes.remove(id),
                (None, _) => std::mem::replace(&mut machine.home, draft.clone()),
            };
            if draft == previous {
                return false;
            }
            pending.revision += 1;
            pending.flush = clear;
            true
        });
    }

    pub fn chat(&self, machine: &str, session: &str) -> Option<ComposerDraft> {
        let saved = self.pending.borrow();
        if saved.generation != self.generation {
            return None;
        }
        saved.data.get(machine)?.chats.get(session).cloned()
    }

    pub fn save_chat(&self, machine: &str, session: &str, draft: &ComposerDraft) {
        let mut released = Vec::new();
        self.pending.send_if_modified(|pending| {
            if pending.generation != self.generation {
                return false;
            }
            let chats = &mut pending.data.entry(machine.to_owned()).or_default().chats;
            if let Some(old) = chats.get(session) {
                if old == draft {
                    return false;
                }
                released = attachments::released_files(old.staged_files(), draft.staged_files());
            }
            if draft.is_empty() {
                if chats.remove(session).is_none() {
                    return false;
                }
                pending.flush = true;
            } else {
                chats.insert(session.to_owned(), draft.clone());
                pending.flush = false;
            }
            pending.revision += 1;
            true
        });
        crate::launch::discard_staged(self, released);
    }

    pub fn clear(&mut self) -> Result<()> {
        anyhow::ensure!(!self.memory_only(), "No durable draft store.");
        self.generation += 1;
        self.previews = Default::default();
        self.pending.send_modify(|pending| {
            *pending = Pending {
                generation: self.generation,
                revision: pending.revision + 1,
                data: Database::new(),
                flush: true,
            };
        });
        recovery::stage_reset(self.profile.checked()?)
    }

    pub fn cleared(&self) -> impl Future<Output = Result<()>> + use<> {
        self.written(self.pending.borrow().revision)
    }

    fn written(&self, revision: u64) -> impl Future<Output = Result<()>> + use<> {
        let receipt = self.receipts.as_ref().map(|writer| writer.wait(revision));
        async move {
            receipt
                .ok_or_else(|| anyhow::anyhow!("No durable draft store."))?
                .await
        }
    }

    pub fn checkpoint(&self) -> impl Future<Output = Result<()>> + use<> {
        let mut revision = None;
        self.pending.send_if_modified(|pending| {
            if pending.generation != self.generation {
                return false;
            }
            pending.revision += 1;
            pending.flush = true;
            revision = Some(pending.revision);
            true
        });
        let receipt = self.written(revision.unwrap_or_default());
        let generation = self.generation;
        let pending = self.pending.subscribe();
        async move {
            anyhow::ensure!(revision.is_some(), "This draft was reset.");
            receipt.await?;
            anyhow::ensure!(
                pending.borrow().generation == generation,
                "This draft was reset."
            );
            Ok(())
        }
    }
}

async fn persist(
    profile: profile::Directory,
    mut receiver: watch::Receiver<Pending>,
    receipts: profile::Receipts,
) {
    while receiver.changed().await.is_ok() {
        if !receiver.borrow().flush {
            let delay = tokio::time::sleep(Duration::from_millis(200));
            tokio::pin!(delay);
            loop {
                tokio::select! {
                    _ = &mut delay => break,
                    changed = receiver.changed() => {
                        if changed.is_err() || receiver.borrow().flush {
                            break;
                        }
                    }
                }
            }
        }
        let (revision, data) = {
            let pending = receiver.borrow_and_update();
            (pending.revision, pending.data.clone())
        };
        let root = profile.clone();
        let result =
            tokio::task::spawn_blocking(move || paths::write_database(&data, root.checked()?))
                .await;
        if let Ok(Err(error)) = &result {
            eprintln!("Could not save composer drafts. {error}");
        }
        receipts.record(revision, matches!(result, Ok(Ok(()))));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use uuid::Uuid;

    fn read(path: &Path) -> Result<Database> {
        Ok(serde_json::from_slice(&fs::read(path)?)?)
    }

    #[cfg(feature = "ui-frames")]
    #[tokio::test]
    async fn frames_can_reserve_drafts_without_feeding_the_writer() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let (mut store, writer) = Drafts::load(temp.path())?;
        let disk = store.clone();
        store.isolate_for_frame();
        let mut launch = LaunchDraft::default();
        launch.text = "frame input".into();
        store.save_launcher("s", None, Some(launch));
        assert_eq!(
            store.clone().launcher("s", None).unwrap().text,
            "frame input"
        );
        assert!(disk.launcher("s", None).is_none());
        assert!(store.checkpoint().await.is_err());
        assert!(store.clear().is_err());
        drop(disk);
        writer.await?;
        assert!(!temp.path().join(DATABASE).exists());
        Ok(())
    }

    #[tokio::test]
    async fn a_checkpoint_waits_for_durable_storage_and_reset_cancels_old_senders() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let (mut store, writer) = Drafts::load(temp.path())?;
        let mut launch = LaunchDraft::default();
        launch.text = "before network work".into();
        store.save_launcher("s", None, Some(launch));
        store.checkpoint().await?;
        assert_eq!(
            read(&temp.path().join(DATABASE))?["s"]
                .home
                .as_ref()
                .unwrap()
                .text,
            "before network work"
        );
        let old = store.clone();
        let saving = store.checkpoint();
        store.clear()?;
        store.cleared().await?;
        assert!(saving.await.is_err());
        assert!(old.checkpoint().await.is_err());
        store.checkpoint().await?;
        assert!(read(&temp.path().join(DATABASE))?.is_empty());
        drop((old, store));
        writer.await?;
        Ok(())
    }

    #[tokio::test]
    async fn reset_removes_only_owned_backups_and_drops_late_edits() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path();
        fs::write(root.join("drafts.json"), "not valid")?;
        let unrelated = root.join("attachments/unrelated");
        fs::create_dir_all(&unrelated)?;
        fs::write(unrelated.join("notes.txt"), "old")?;
        let old = root.join("attachments").join(Uuid::new_v4().to_string());
        fs::create_dir(&old)?;
        fs::write(old.join("old"), "old")?;
        fs::write(root.join("drafts.backup.unreadable"), "unrelated")?;
        let (mut drafts, saved) = Drafts::load(root)?;
        let latest = drafts.attachments.join(Uuid::new_v4().to_string());
        fs::create_dir(&latest)?;
        fs::write(latest.join("latest"), "before")?;
        let stale = drafts.clone();
        drafts.clear()?;
        drafts.cleared().await?;
        assert!(read(&root.join("drafts.json"))?.is_empty());
        assert!(!latest.exists());
        assert!(!old.exists());
        assert_eq!(fs::read(unrelated.join("notes.txt"))?, b"old");
        fs::write(drafts.attachments.join("new"), "after")?;
        clear_backups(root)?;
        let draft = || serde_json::from_value(serde_json::json!({"text":"test"})).unwrap();
        stale.save_launcher("old", None, Some(draft()));
        drafts.save_launcher("new", None, Some(draft()));
        assert!(stale.launcher("new", None).is_none());
        drop((stale, drafts));
        saved.await?;
        let data = read(&root.join("drafts.json"))?;
        assert!(!data.contains_key("old"));
        assert_eq!(data["new"].home.as_ref().unwrap().text, "test");
        assert_eq!(fs::read_dir(root)?.count(), 3);
        assert_eq!(fs::read(root.join("attachments/new"))?, b"after");
        assert_eq!(
            fs::read(root.join("drafts.backup.unreadable"))?,
            b"unrelated"
        );
        Ok(())
    }

    #[tokio::test]
    async fn last_edit_is_flushed_on_drop_and_disjoint_across_machines_and_panes() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let (drafts, saved) = Drafts::load(temp.path())?;
        for (machine, pane, text) in [
            ("one", None, "partial"),
            ("one", Some("pane"), "another"),
            ("two", None, "independent"),
            ("one", None, "final"),
        ] {
            drafts.save_launcher(
                machine,
                pane,
                Some(serde_json::from_value(serde_json::json!({"text": text}))?),
            );
        }
        drop(drafts);
        saved.await?;
        let (restored, saved) = Drafts::load(temp.path())?;
        assert_eq!(restored.launcher("one", None).unwrap().text, "final");
        assert_eq!(
            restored.launcher("one", Some("pane")).unwrap().text,
            "another"
        );
        assert_eq!(restored.launcher("two", None).unwrap().text, "independent");
        assert!(restored.launcher("two", Some("pane")).is_none());
        restored.save_launcher("one", Some("pane"), None);
        drop(restored);
        saved.await?;
        let data = read(&temp.path().join("drafts.json"))?;
        assert!(data["one"].panes.is_empty());
        assert_eq!(data["two"].home.as_ref().unwrap().text, "independent");
        Ok(())
    }
}
