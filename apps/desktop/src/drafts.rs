use crate::{launch::LaunchDraft, profile};
use anyhow::{Context, Result};
use desktop_chat::ComposerDraft;
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::{sync::watch, task::JoinHandle};
use uuid::Uuid;

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct MachineDrafts {
    home: Option<LaunchDraft>,
    panes: BTreeMap<String, LaunchDraft>,
    chats: BTreeMap<String, ComposerDraft>,
}

type Database = BTreeMap<String, MachineDrafts>;

#[derive(Default)]
struct Pending {
    data: Database,
    flush: bool,
}

#[derive(Clone)]
pub struct Drafts {
    pending: watch::Sender<Pending>,
    pub attachments: PathBuf,
}

impl Drafts {
    pub fn load(directory: &Path) -> Result<(Self, JoinHandle<()>)> {
        let file = directory.join("drafts.json");
        let attachments = directory.join("attachments");
        let data = read(&file)?;
        remove_orphans(&attachments, &data);
        let (pending, receiver) = watch::channel(Pending { data, flush: false });
        let writer = desktop_core::spawn(persist(file, receiver));
        Ok((
            Self {
                pending,
                attachments,
            },
            writer,
        ))
    }

    pub fn launcher(&self, machine: &str, pane: Option<&str>) -> Option<LaunchDraft> {
        let saved = self.pending.borrow();
        let drafts = saved.data.get(machine)?;
        match pane {
            Some(id) => drafts.panes.get(id).cloned(),
            None => drafts.home.clone(),
        }
    }

    pub fn save_launcher(&self, machine: &str, pane: Option<&str>, draft: Option<LaunchDraft>) {
        self.pending.send_if_modified(|pending| {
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
            pending.flush = clear;
            true
        });
    }

    pub fn chat(&self, machine: &str, session: &str) -> Option<ComposerDraft> {
        self.pending
            .borrow()
            .data
            .get(machine)?
            .chats
            .get(session)
            .cloned()
    }

    pub fn save_chat(&self, machine: &str, session: &str, draft: &ComposerDraft) {
        self.pending.send_if_modified(|pending| {
            let chats = &mut pending.data.entry(machine.to_owned()).or_default().chats;
            if draft.is_empty() {
                if chats.remove(session).is_none() {
                    return false;
                }
                pending.flush = true;
            } else {
                if chats.get(session) == Some(draft) {
                    return false;
                }
                chats.insert(session.to_owned(), draft.clone());
                pending.flush = false;
            }
            true
        });
    }

    pub fn clear(&self) {
        self.pending.send_replace(Pending {
            data: Database::new(),
            flush: true,
        });
        let attachments = self.attachments.clone();
        desktop_core::spawn(async move {
            let _ = tokio::fs::remove_dir_all(attachments).await;
        });
    }
}

fn read(file: &Path) -> Result<Database> {
    if !file.try_exists()? {
        return Ok(Database::new());
    }
    let bytes = fs::read(file).context("Could not read composer drafts")?;
    match serde_json::from_slice(&bytes) {
        Ok(data) => Ok(data),
        Err(_) => {
            let backup = file.with_extension(format!("{}.unreadable", Uuid::new_v4()));
            fs::rename(file, &backup).context("Could not preserve unreadable drafts")?;
            let attachments = file.with_file_name("attachments");
            if attachments.try_exists()? {
                fs::rename(attachments, backup.with_extension("attachments"))
                    .context("Could not preserve unreadable attachments")?;
            }
            eprintln!("The unreadable drafts file was retained in the desktop profile.");
            Ok(Database::new())
        }
    }
}

fn remove_orphans(directory: &Path, data: &Database) {
    let Ok(entries) = fs::read_dir(directory) else {
        return;
    };
    let ids: BTreeSet<_> = data
        .values()
        .flat_map(|m| m.home.iter().chain(m.panes.values()))
        .flat_map(|draft| draft.files.iter().map(|file| file.id))
        .collect();
    for entry in entries.flatten() {
        if let Ok(id) = Uuid::parse_str(&entry.file_name().to_string_lossy())
            && !ids.contains(&id)
        {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
}

async fn persist(file: PathBuf, mut receiver: watch::Receiver<Pending>) {
    while receiver.changed().await.is_ok() {
        if !receiver.borrow().flush {
            let delay = tokio::time::sleep(Duration::from_millis(200));
            tokio::pin!(delay);
            // Bound writes during typing and drain the last edit on shutdown.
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
        let data = receiver.borrow_and_update().data.clone();
        let path = file.clone();
        match tokio::task::spawn_blocking(move || profile::write(&data, &path)).await {
            Ok(Ok(())) => {}
            Ok(Err(error)) => eprintln!("Could not save composer drafts. {error}"),
            Err(error) => eprintln!("Composer draft writer stopped. {error}"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
