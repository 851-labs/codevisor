mod copying;
mod field;
mod gallery;
mod opening;
mod picker;
mod thumbnail;
use copying::{Copying, Job};
use field::Field;

use super::{
    ActiveDraft, Launcher, Promotion,
    files::{self, PendingFiles, Preview, Source, StagedFile},
};
use desktop_transcript::TranscriptPane;
use desktop_ui::run;
use gpui::{ClipboardEntry, ClipboardItem, Context, Entity, Task, Window};
use std::{
    cell::RefCell,
    collections::{HashMap, VecDeque},
    path::PathBuf,
    sync::Arc,
};

use desktop_chat::composer::MAX_FILES as LIMIT;
const RUNNER_ATTACHMENTS_UNAVAILABLE: &str =
    "This sandbox accepts text only. Paste text without files or images.";

#[derive(Default)]
pub(super) struct Attachments {
    session: Arc<()>,
    staging: Option<Copying>,
    pub(super) opening: Option<uuid::Uuid>,
    picking: bool,
    ready: Option<tokio::sync::oneshot::Sender<()>>,
    scroll: gpui::ScrollHandle,
    pub error: Option<String>,
    queued: VecDeque<Job>,
    loading: RefCell<HashMap<StagedFile, Task<()>>>,
    previews: HashMap<StagedFile, (PathBuf, Preview)>,
    pub preview: Option<Entity<TranscriptPane>>,
    opening_preview: Option<opening::OpeningPreview>,
    #[cfg(feature = "ui-frames")]
    frame_row: RefCell<Option<gpui::WeakEntity<()>>>,
}

#[derive(Clone)]
struct Owner {
    session: Arc<()>,
    directory: PathBuf,
}

impl Attachments {
    pub fn staging(&self) -> bool {
        self.staging.is_some()
    }

    fn owner(&self, draft: &ActiveDraft) -> Owner {
        Owner {
            session: self.session.clone(),
            directory: draft.store.attachments.clone(),
        }
    }

    fn same_session(&self, owner: &Owner, draft: &ActiveDraft) -> bool {
        Arc::ptr_eq(&self.session, &owner.session) && owner.directory == draft.store.attachments
    }

    fn current(&self, owner: &Owner, draft: &ActiveDraft) -> bool {
        self.same_session(owner, draft) && draft.owns_attachments()
    }

    fn finish_preview(
        &mut self,
        owner: &Owner,
        draft: &ActiveDraft,
        file: StagedFile,
        preview: Preview,
    ) {
        if !self.current(owner, draft)
            || !(draft.files.contains(&file) || draft.next.files.contains(&file))
        {
            return;
        }
        self.loading.get_mut().remove(&file);
        self.previews
            .insert(file, (owner.directory.clone(), preview));
    }

    fn preview_for(&self, draft: &ActiveDraft, file: &StagedFile) -> Option<&Preview> {
        let (directory, preview) = self.previews.get(file)?;
        (directory == &draft.store.attachments).then_some(preview)
    }
}

impl ActiveDraft {
    fn owns_files(&self, saved: &super::LaunchDraft) -> bool {
        saved.files == self.files && saved.next.staged_files().eq(self.next.staged_files())
    }

    pub(super) fn owns_attachments(&self) -> bool {
        match self.saved() {
            Some(saved) => self.owns_files(&saved),
            None => {
                self.slot.is_none()
                    && self.files.is_empty()
                    && self.next.staged_files().next().is_none()
            }
        }
    }
}

fn clipboard_files(item: &ClipboardItem, runner: bool) -> Result<Vec<Source>, &'static str> {
    let mut sources = Vec::new();
    for entry in item.entries() {
        match entry {
            ClipboardEntry::String(_) => {}
            _ if runner => return Err(RUNNER_ATTACHMENTS_UNAVAILABLE),
            ClipboardEntry::Image(image) => sources.push(Source::Image(image.clone())),
            ClipboardEntry::ExternalPaths(paths) => {
                sources.extend(paths.paths().iter().cloned().map(Source::File))
            }
        }
    }
    Ok(sources)
}

impl Launcher {
    #[cfg(target_os = "linux")]
    pub(super) fn clipboard(&self, cx: &Context<Self>) -> gpui::Div {
        let owner = self.attachments.owner(&self.draft);
        let field = self.attachment_field();
        let editor = self
            .following
            .as_ref()
            .filter(|_| field == Field::FollowUp)
            .map_or(&self.editor, |next| &next.editor);
        let slot = self.draft.slot.as_ref().map(|slot| slot.id);
        desktop_chat::composer::file_paste(
            desktop_chat::composer::quote_clipboard(editor),
            editor,
            cx,
            move |this, item, _, cx| {
                if this.attachments.current(&owner, &this.draft)
                    && slot == this.draft.slot.as_ref().map(|slot| slot.id)
                    && field == this.attachment_field()
                    && this.can_edit_files()
                {
                    this.paste(item, cx);
                }
            },
        )
    }

    pub(super) fn paste(&mut self, item: &ClipboardItem, cx: &mut Context<Self>) -> bool {
        match clipboard_files(item, self.runner_destination()) {
            Ok(sources) if sources.is_empty() => return false,
            Ok(sources) => self.queue_files(sources, cx),
            Err(message) => {
                self.attachments.error = Some(message.into());
                cx.notify();
            }
        }
        true
    }

    pub(super) fn add_files(
        &mut self,
        paths: Vec<PathBuf>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.queue_files(paths.into_iter().map(Source::File).collect(), cx);
        self.focus(window, cx);
    }

    pub(super) fn drop_slots(&self) -> usize {
        if !self.accepts_files() || !self.draft.owns_attachments() {
            return 0;
        }
        self.attachments.slots(self.occupied())
    }

    pub(super) fn drop_files(
        &mut self,
        files: &gpui::ExternalPaths,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.accepts_files() {
            return;
        }
        match desktop_chat::composer::dropped_paths(files.paths(), self.drop_slots()) {
            Ok(paths) => self.add_files(paths.into_iter().cloned().collect(), window, cx),
            Err(error) => {
                self.attachments.error = Some(error.to_string());
                cx.notify();
            }
        }
    }

    pub(super) fn drop_workspace_file(
        &mut self,
        file: &desktop_core::WorkspaceFile,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        cx.stop_propagation();
        if let Err(error) = file.attachable() {
            self.attachments.error = Some(error.to_string());
            cx.notify();
            return;
        }
        self.queue_files(vec![Source::Workspace(file.clone())], cx);
        self.focus(window, cx);
    }

    fn queue_files(&mut self, mut sources: Vec<Source>, cx: &mut Context<Self>) {
        if self.runner_destination() {
            self.attachments.error = Some(RUNNER_ATTACHMENTS_UNAVAILABLE.into());
            cx.notify();
            return;
        }
        if !self.accepts_files() || sources.is_empty() || !self.draft.owns_attachments() {
            return;
        }
        let mut seen = std::collections::HashSet::new();
        sources.retain(|source| match source {
            Source::File(path) => seen.insert(path.clone()),
            Source::Image(_) | Source::NamedImage(..) | Source::Workspace(_) => true,
        });
        if !self.attachments.fits(self.occupied(), sources.len()) {
            self.attachments.error = Some(format!("Attach up to {LIMIT} files per message."));
            cx.notify();
            return;
        }
        self.attachments.error = None;
        self.attachments.enqueue(sources);
        self.stage_next(self.attachment_field(), cx);
    }

    fn accept_files(
        &mut self,
        pending: PendingFiles,
        field: Field,
        cx: &mut Context<Self>,
    ) -> anyhow::Result<()> {
        let files = pending.files()?;
        let count = field.files(&self.draft).len();
        field.files_mut(&mut self.draft).extend_from_slice(&files);
        self.save_draft(cx);
        if !self.draft.owns_attachments() {
            field.files_mut(&mut self.draft).truncate(count);
            anyhow::bail!("This draft has changed.");
        }
        pending.keep();
        if !files.is_empty() {
            if field == Field::Opening {
                self.attachments.close_opening_preview();
            }
            self.attachments
                .scroll
                .scroll_to_item(field.files(&self.draft).len() - 1);
        }
        self.load_previews(&files, cx);
        Ok(())
    }

    pub(super) fn load_previews(&self, files: &[StagedFile], cx: &mut Context<Self>) {
        if files.is_empty() || !self.draft.owns_attachments() {
            return;
        }
        for file in files {
            let owner = self.attachments.owner(&self.draft);
            let directory = owner.directory.clone();
            let source = file.clone();
            let expected = file.clone();
            let task = run(
                cx,
                async move { source.preview(&directory).await },
                move |this, result, _| {
                    if !matches!(this.promotion, Promotion::Locked) {
                        this.attachments.finish_preview(
                            &owner,
                            &this.draft,
                            expected,
                            result.unwrap_or(Preview::Unavailable),
                        );
                    }
                },
            );
            self.attachments
                .loading
                .borrow_mut()
                .insert(file.clone(), task);
        }
    }
}

#[cfg(test)]
mod tests;
