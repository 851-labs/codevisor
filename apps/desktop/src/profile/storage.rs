use super::{Directory, Preferences, Replacement, write};
use anyhow::{Context, Result, ensure};
use std::sync::Arc;
use tokio::{sync::watch, task::JoinHandle};

#[derive(Clone, Default)]
pub(crate) struct Receipts(watch::Sender<(u64, bool)>);

impl Receipts {
    pub fn record(&self, revision: u64, ok: bool) {
        self.0.send_replace((revision, ok));
    }

    pub fn wait(&self, revision: u64) -> impl Future<Output = Result<()>> + use<> {
        let mut listener = self.0.subscribe();
        async move {
            let (_, written) = *listener
                .wait_for(|(completed, _)| *completed >= revision)
                .await
                .context("Profile writer stopped")?;
            ensure!(written, "Could not persist profile changes");
            Ok(())
        }
    }
}

struct Snapshot {
    revision: u64,
    preferences: Arc<Preferences>,
    committed: Vec<Replacement>,
}

#[derive(Clone)]
pub(super) struct Storage {
    latest: watch::Sender<Snapshot>,
    receipts: Receipts,
}

impl Storage {
    pub(super) fn start(directory: Directory, initial: &Preferences) -> (Self, JoinHandle<()>) {
        let (latest, mut pending) = watch::channel(Snapshot {
            revision: 0,
            preferences: Arc::new(initial.clone()),
            committed: Vec::new(),
        });
        let receipts = Receipts::default();
        receipts.record(0, true);
        let finished = receipts.clone();
        let writer = desktop_core::spawn(async move {
            while pending.changed().await.is_ok() {
                let (revision, data) = {
                    let current = pending.borrow_and_update();
                    (current.revision, current.preferences.clone())
                };
                let directory = directory.clone();
                let result = tokio::task::spawn_blocking(move || {
                    let file = directory.checked()?.join("profile.json");
                    write(&data, &file)
                })
                .await;
                if let Ok(Err(error)) = &result {
                    eprintln!("Cannot save desktop preferences. {error}");
                }
                finished.record(revision, matches!(result, Ok(Ok(()))));
            }
        });
        (Self { latest, receipts }, writer)
    }

    pub(super) fn save(&self, mut preferences: Preferences) {
        self.latest.send_modify(|snapshot| {
            snapshot
                .committed
                .retain(|change| change.commit(&mut preferences, true));
            snapshot.preferences = Arc::new(preferences);
            snapshot.revision += 1;
        });
    }

    pub(super) fn flush(&self) -> impl Future<Output = Result<()>> + use<> {
        self.receipts.wait(self.latest.borrow().revision)
    }

    pub(super) async fn commit(&self, change: Replacement) -> Result<()> {
        self.latest.send_if_modified(|snapshot| {
            if !change.commit(Arc::make_mut(&mut snapshot.preferences), true) {
                return false;
            }
            snapshot.committed.push(change);
            snapshot.revision += 1;
            true
        });
        self.flush().await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn credential_completion_survives_a_closed_view_and_unrelated_saves() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let file = temp.path().join("profile.json");
        let mut prefs = Preferences::default();
        let (storage, writer) = Storage::start(super::super::directory::lock(temp.path())?, &prefs);
        let (change, _) = prefs.replace_cloud("https://example.invalid".into());
        storage.save(prefs.clone());
        storage.commit(change).await?;
        prefs.welcomed = true;
        storage.save(prefs);
        drop(storage);
        writer.await?;
        let saved: Preferences = serde_json::from_slice(&std::fs::read(file)?)?;
        assert!(saved.welcomed);
        assert_eq!(
            saved.cloud_origin.as_deref(),
            Some("https://example.invalid")
        );
        Ok(())
    }

    #[tokio::test]
    async fn neither_late_save_nor_a_previous_commit_can_undo_sign_out() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let file = temp.path().join("profile.json");
        let mut prefs = Preferences::default();
        let (storage, writer) = Storage::start(super::super::directory::lock(temp.path())?, &prefs);
        let (change, _) = prefs.replace_cloud("https://example.invalid".into());
        storage.save(prefs.clone());
        storage.commit(change.clone()).await?;
        prefs.forget_cloud();
        storage.save(prefs);
        storage.commit(change).await?;
        let mut saved: Preferences = serde_json::from_slice(&std::fs::read(file)?)?;
        assert!(saved.forget_cloud().is_none());
        drop(storage);
        writer.await?;
        Ok(())
    }

    #[tokio::test]
    async fn failed_writes_are_reported_and_newer_snapshots_can_retry() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let path = temp.path().join("profile.json");
        let (storage, writer) = Storage::start(
            super::super::directory::lock(temp.path())?,
            &Preferences::default(),
        );
        std::fs::create_dir(&path)?;
        storage.save(Preferences::default());
        assert!(storage.flush().await.is_err());
        std::fs::remove_dir(&path)?;
        storage.save(Preferences::default());
        storage.flush().await?;
        assert!(path.is_file());
        drop(storage);
        writer.await?;
        Ok(())
    }
}
