use super::{Chip, MissingFile, Reattach, Upload, transfer::Unavailable};
use anyhow::{Context as _, Result, ensure};
use desktop_core::Client;
use gpui::{App, AppContext, Entity, EntityId, WeakEntity};
use std::path::PathBuf;

const CHANGED: &str = "The attachments changed. Try again.";

pub(crate) struct FileRetry {
    missing: Vec<MissingFile>,
    selected: Vec<PathBuf>,
}

pub(crate) struct FailedChecks(Vec<(EntityId, Upload, Unavailable)>);

impl FileRetry {
    pub fn check(
        files: &[Entity<Chip>],
        cx: &App,
    ) -> impl Future<Output = Result<FailedChecks>> + use<> {
        let checks: Vec<_> = files
            .iter()
            .filter_map(|file| {
                let chip = file.read(cx);
                chip.error()?;
                let check = chip.open_staged()?;
                Some((file.entity_id(), Upload::capture(chip), check))
            })
            .collect();
        async move {
            if checks.is_empty() {
                return Ok(FailedChecks(Vec::new()));
            }
            desktop_core::background(async move {
                let mut failed = Vec::new();
                for (id, upload, check) in checks {
                    if let Err(error) = check.await {
                        failed.push((id, upload, error.downcast::<Unavailable>()?));
                    }
                }
                Ok(FailedChecks(failed))
            })
            .await
        }
    }

    pub fn current(&self, files: &[Entity<Chip>], cx: &App) -> bool {
        files
            .iter()
            .filter_map(|file| MissingFile::from_chip(file, cx))
            .eq(self.missing.iter().cloned())
    }

    pub async fn select<T: 'static>(
        mut self,
        owner: &WeakEntity<T>,
        cx: &mut impl AppContext,
        current: impl Fn(&mut T, &App, &Self) -> bool,
    ) -> Result<Option<Self>> {
        if self.missing.is_empty() {
            return Ok(Some(self));
        }
        let selected = Reattach::Retry
            .choose(&self.missing, owner, cx, |this, cx| {
                current(this, cx, &self)
            })
            .await?;
        let Some(paths) = selected else {
            return Ok(None);
        };
        self.selected = paths;
        Ok(Some(self))
    }

    pub fn resume(self, files: &[Entity<Chip>], client: &Client, cx: &mut App) -> Result<()> {
        ensure!(
            self.selected.len() == self.missing.len() && self.current(files, cx),
            CHANGED
        );
        let mut paths = self.selected.into_iter();
        for file in files {
            if file.read(cx).error().is_none() {
                continue;
            }
            if file.read(cx).needs_file() {
                let path = paths.next().context(CHANGED)?;
                file.update(cx, |chip, cx| chip.reattach(path, client, cx));
            } else {
                file.update(cx, |chip, cx| chip.start(client.clone(), cx));
            }
        }
        Ok(())
    }
}

impl FailedChecks {
    pub fn prepare(self, files: &[Entity<Chip>], cx: &mut App) -> Result<FileRetry> {
        for (id, upload, error) in self.0 {
            let file = files
                .iter()
                .find(|file| file.entity_id() == id)
                .context(CHANGED)?;
            let chip = file.read(cx);
            ensure!(
                chip.error().is_some() && !chip.needs_file() && Upload::capture(chip) == upload,
                CHANGED
            );
            file.update(cx, |chip, cx| {
                chip.fail_upload(error.into());
                cx.notify();
            });
        }
        Ok(FileRetry {
            missing: files
                .iter()
                .filter_map(|file| MissingFile::from_chip(file, cx))
                .collect(),
            selected: Vec::new(),
        })
    }
}
