use super::{Chip, Copies, Source, Transfer, transfer::Unavailable};
use crate::{
    ChatPane,
    session::Attachment,
    staging::{self, StagedFile},
};
use anyhow::{Context as _, Result, ensure};
use desktop_core::{Client, download_name::is_portable_component};
use desktop_media::preview::DeviceFile;
use desktop_ui::run;
use gpui::{App, Context, Entity};
use serde::{Deserialize, Serialize};
use std::{path::PathBuf, sync::Arc};

type Preview = dyn Fn(&StagedFile) -> Option<DeviceFile> + Send + Sync;

#[derive(Clone)]
pub struct FileStore {
    scope: String,
    directory: PathBuf,
    preview: Arc<Preview>,
    verify: Arc<dyn Fn() -> Result<()> + Send + Sync>,
}

impl ChatPane {
    pub fn set_attachment_store(&mut self, store: FileStore) {
        self.file_store =
            (!self.api.client.is_runner() && !store.scope.trim().is_empty()).then_some(store);
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Upload {
    Completed(Attachment),
    Interrupted(String),
    Staged { scope: String, file: StagedFile },
}

impl Upload {
    pub fn capture(chip: &Chip) -> Self {
        if let Some(file) = chip.attachment() {
            return Self::Completed(file.clone());
        }
        if let (Some(Source::Staged(file)), Some(store)) = (&chip.source, &chip.store) {
            return Self::Staged {
                scope: store.scope.clone(),
                file: file.clone(),
            };
        }
        chip.original
            .clone()
            .unwrap_or_else(|| Self::Interrupted(chip.display_name().into()))
    }

    pub fn staged(&self) -> Option<&StagedFile> {
        match self {
            Self::Staged { file, .. } => Some(file),
            _ => None,
        }
    }

    pub fn restore(&self, store: Option<&FileStore>, outgoing: bool) -> Chip {
        let mut chip = match self {
            Self::Completed(file) => return Chip::uploaded(file.clone()),
            Self::Interrupted(name) => Chip::interrupted(name.clone()),
            Self::Staged { scope, file } if store.is_some_and(|s| s.accepts(scope, file)) => {
                let mut chip = Chip::pending(Source::Staged(file.clone()));
                chip.state = if outgoing {
                    Transfer::Failed("Retry the message to resume uploading.".into())
                } else {
                    Transfer::Staged
                };
                chip
            }
            Self::Staged { file, .. } => {
                let mut chip = Chip::interrupted(file.label().into());
                chip.original = Some(self.clone());
                chip
            }
        };
        chip.store = store.cloned();
        chip
    }
}

impl FileStore {
    pub fn new(
        scope: String,
        directory: PathBuf,
        verify: impl Fn() -> Result<()> + Send + Sync + 'static,
        preview: impl Fn(&StagedFile) -> Option<DeviceFile> + Send + Sync + 'static,
    ) -> Self {
        Self {
            scope,
            directory,
            verify: Arc::new(verify),
            preview: Arc::new(preview),
        }
    }

    pub(crate) fn staged(&self, file: &StagedFile) -> Option<Upload> {
        self.accepts(&self.scope, file).then(|| Upload::Staged {
            scope: self.scope.clone(),
            file: file.clone(),
        })
    }

    pub(super) fn same_location(&self, other: &Self) -> bool {
        self.scope == other.scope && self.directory == other.directory
    }

    fn accepts(&self, scope: &str, file: &StagedFile) -> bool {
        !scope.trim().is_empty()
            && self.scope == scope
            && !file.id.is_nil()
            && is_portable_component(&file.name)
    }

    async fn checked(&self) -> Result<PathBuf> {
        let verify = self.verify.clone();
        tokio::task::spawn_blocking(move || verify()).await??;
        Ok(self.directory.clone())
    }

    async fn open(&self, file: &StagedFile) -> Result<tokio::fs::File> {
        let root = self.checked().await?;
        Ok(file.open_for_upload(&root).await.map_err(Unavailable)?)
    }

    pub(super) async fn prepare(
        &self,
        input: staging::Source,
    ) -> Result<(staging::PendingFiles, StagedFile)> {
        let root = self.checked().await?;
        let selected = matches!(input, staging::Source::File(_));
        let batch = match staging::prepare(root, vec![input]).await {
            Err(error) if selected => return Err(Unavailable(error).into()),
            result => result?,
        };
        let mut files = batch.files()?;
        ensure!(files.len() == 1, "The selected file could not be copied.");
        let file = files
            .pop()
            .context("The selected file could not be copied.")?;
        self.checked().await?;
        Ok((batch, file))
    }

    pub(super) async fn send(&self, client: &Client, file: &StagedFile) -> Result<Attachment> {
        let stream = self.open(file).await?;
        client.verify_connection().await?;
        self.checked().await?;
        crate::upload::send_file(client, &file.name, stream).await
    }

    pub(super) fn local(&self, file: &StagedFile, copies: &Copies) -> Option<DeviceFile> {
        let preview = (self.preview)(file)?;
        let Copies::QueueEdit(leases) = copies else {
            return Some(preview);
        };
        let verify = self.verify.clone();
        leases.checked_device(&self.directory, file, move || {
            let _active = &preview;
            verify()
        })
    }
}

impl Source {
    fn stage(&self) -> Option<staging::Source> {
        match self {
            Self::Path(path) => Some(staging::Source::File(path.clone())),
            Self::Workspace(file) => Some(staging::Source::Workspace(file.clone())),
            Self::Image(image, name) => {
                Some(staging::Source::NamedImage(name.clone(), image.clone()))
            }
            Self::Staged(_) => None,
        }
    }
}

impl Chip {
    pub(super) fn open_staged(
        &self,
    ) -> Option<impl Future<Output = Result<tokio::fs::File>> + Send + use<>> {
        let Source::Staged(file) = self.source.as_ref()? else {
            return None;
        };
        let store = self.store.clone()?;
        let file = file.clone();
        Some(async move { store.open(&file).await })
    }

    pub(super) fn restore_preview(&mut self, client: Client, cx: &mut Context<Self>) {
        let Some(check) = self.open_staged() else {
            self.load_thumbnail(client, cx);
            return;
        };
        self.task = Some(run(cx, check, move |chip, result, cx| {
            if !matches!(chip.state, Transfer::Staged) || chip.task.take().is_none() {
                return;
            }
            match result {
                Ok(_) => chip.load_thumbnail(client, cx),
                Err(error) => chip.fail_upload(error),
            }
        }));
    }

    pub(crate) fn resume_staged(chip: &Entity<Self>, client: &Client, cx: &mut App) {
        if matches!(chip.read(cx).state, Transfer::Staged) {
            chip.update(cx, |chip, cx| chip.start(client.clone(), cx));
        }
    }

    pub(super) fn prepare_upload(
        &mut self,
        source: &Source,
        client: &Client,
        cx: &mut Context<Self>,
    ) -> bool {
        let (Some(store), Some(input)) = (self.store.clone(), source.stage()) else {
            return false;
        };
        let client = client.clone();
        self.task = Some(run(
            cx,
            async move { store.prepare(input).await },
            move |chip, result, cx| {
                if chip.finish_staging(result) {
                    chip.start(client, cx);
                }
            },
        ));
        true
    }

    pub(super) fn finish_staging(
        &mut self,
        result: Result<(staging::PendingFiles, StagedFile)>,
    ) -> bool {
        if !matches!(self.state, Transfer::Uploading) || self.task.take().is_none() {
            return false;
        }
        match result {
            Ok((batch, file)) => {
                self.original = None;
                self.source = Some(Source::Staged(file));
                match &mut self.copies {
                    Copies::Stored => batch.keep(),
                    Copies::QueueEdit(leases) => leases.stage(batch),
                }
                true
            }
            Err(error) => {
                self.fail_upload(error);
                false
            }
        }
    }
}
