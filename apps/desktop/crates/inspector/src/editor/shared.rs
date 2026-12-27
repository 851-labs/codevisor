use super::{buffer::SharedBuffer, *};
use crate::{drafts::LegacyBackup, file_pane::FileDeleted};

pub(crate) struct SharedDocument {
    pub(super) client: Client,
    pub(super) location: Location,
    pub(super) content: SharedBuffer,
    pub(super) draft: Option<DraftFile>,
    pub(super) legacy_backup: Option<LegacyBackup>,
    pub(super) rename: rename::Rename,
    pub(super) backup_work: Option<Task<()>>,
    pub(super) backup_error: Option<&'static str>,
    pub(super) loading: Option<Task<()>>,
    pub(super) debounce: Option<Task<()>>,
    watch: Option<Task<()>>,
    read_id: u64,
    recheck: Option<Poll>,
    sessions: usize,
}

#[derive(Clone, Copy)]
pub(super) enum Poll {
    Rendered,
    Reveal,
}

impl EventEmitter<Poll> for SharedDocument {}
impl EventEmitter<FileDeleted> for SharedDocument {}

impl SharedDocument {
    pub(crate) fn new(
        client: Client,
        location: Location,
        draft: Option<DraftFile>,
        cx: &mut Context<Self>,
    ) -> Self {
        cx.on_release(Self::release).detach();
        Self {
            client,
            location,
            content: SharedBuffer::default(),
            draft,
            legacy_backup: None,
            rename: rename::Rename::default(),
            backup_work: None,
            backup_error: None,
            loading: None,
            debounce: None,
            watch: None,
            read_id: 0,
            recheck: None,
            sessions: 0,
        }
    }

    pub(super) fn attach(&mut self, cx: &mut Context<Self>) {
        self.sessions += 1;
        if self.sessions > 1 {
            return;
        }
        self.watch_disk(cx);
        if self.loading.is_none() {
            self.resume_document(cx);
        }
    }

    fn watch_disk(&mut self, cx: &mut Context<Self>) {
        self.watch = (!self.location.saved()).then(|| {
            cx.spawn(async move |weak, cx| {
                loop {
                    cx.background_executor().timer(Duration::from_secs(3)).await;
                    if weak.update(cx, |_, cx| cx.emit(Poll::Rendered)).is_err() {
                        break;
                    }
                }
            })
        });
    }

    pub(super) fn detach(&mut self, cx: &mut Context<Self>) {
        self.sessions -= 1;
        if self.sessions == 0 {
            self.watch = None;
        }
        self.flush_autosave(cx);
    }

    pub(super) fn media(&self) -> Option<Kind> {
        Kind::media(self.location.name()).filter(|kind| !kind.supports_source())
    }

    pub(super) fn current_read(&self) -> Option<u64> {
        self.loading.as_ref().map(|_| self.read_id)
    }

    pub(super) fn on_reveal(&mut self, refresh: visibility::Refresh, cx: &mut Context<Self>) {
        if !self.active() {
            return;
        }
        match refresh {
            visibility::Refresh::Now => {
                self.watch_disk(cx);
                self.refresh(cx);
            }
            visibility::Refresh::WhenIdle => self.recheck = Some(Poll::Reveal),
        }
    }

    pub(super) fn activation(&mut self, active: bool, cx: &mut Context<Self>) {
        if !self.active() || self.location.saved() {
            return;
        }
        if active {
            self.refresh(cx);
        } else {
            self.flush_autosave(cx);
            let busy = self.loading.is_some() || self.content.buffer.saving;
            self.recheck = busy.then_some(Poll::Rendered);
        }
    }

    fn poll_if_needed(&mut self, cx: &mut Context<Self>) {
        if let Some(poll) = self.recheck.take()
            && self.sessions > 0
        {
            if matches!(poll, Poll::Reveal) {
                self.watch_disk(cx);
            }
            cx.emit(poll);
        }
    }

    pub(super) fn refresh(&mut self, cx: &mut Context<Self>) {
        let buffer = &self.content.buffer;
        if !self.active() || self.loading.is_some() || buffer.saving {
            return;
        }
        self.recheck = None;
        let client = self.client.clone();
        let location = self.location.clone();
        let version = buffer.version();
        let media = self.media().is_some() && !buffer.dirty;
        if media && location.saved() {
            cx.notify();
            return;
        }
        let requested = if media {
            version.clone()
        } else {
            buffer.conditional_version()
        };
        let retry_missing = self.content.retry_missing();
        self.read_id = self.read_id.wrapping_add(1);
        self.loading = Some(desktop_ui::run(
            cx,
            async move { Ok(location.read(client, requested, retry_missing).await) },
            move |this, result, cx| {
                this.loading = None;
                let buffer = &this.content.buffer;
                if !this.active() || buffer.saving || buffer.version() != version {
                    return;
                }
                let was_dirty = buffer.dirty;
                let mut response = result.unwrap_or_else(|err| Err(Issue::from(err)));
                if media && let Ok(Some(snapshot)) = &mut response {
                    snapshot.content = None;
                    snapshot.writable = false;
                }
                let deleted = this.content.receive(version, response, retry_missing);
                if deleted && !this.location.saved() {
                    cx.emit(FileDeleted {
                        path: this.location.path.clone(),
                    });
                }
                if was_dirty && !this.content.buffer.dirty {
                    this.backup(false, cx);
                }
                this.schedule_autosave(cx);
                this.poll_if_needed(cx);
            },
        ));
        cx.notify();
    }

    pub(super) fn edit(
        &mut self,
        text: Rope,
        event: &InputEditsEvent,
        cx: &mut Context<Self>,
    ) -> u64 {
        self.content.edit(text, event.edits());
        self.backup(true, cx);
        self.debounce = None;
        self.schedule_autosave(cx);
        cx.notify();
        self.content.revision
    }

    fn schedule_autosave(&mut self, cx: &mut Context<Self>) {
        if !self.content.buffer.can_autosave() {
            self.debounce = None;
        } else if self.debounce.is_none() {
            self.debounce = Some(cx.spawn(async move |weak, cx| {
                cx.background_executor()
                    .timer(Duration::from_millis(500))
                    .await;
                let _ = weak.update(cx, |this, cx| this.save(false, cx));
            }));
        }
    }

    pub(crate) fn flush_autosave(&mut self, cx: &mut Context<Self>) {
        if self.content.buffer.can_autosave() {
            self.save(false, cx);
        } else if self.backup_work.is_some() {
            self.backup(false, cx);
        }
    }

    pub(super) fn save(&mut self, recreate: bool, cx: &mut Context<Self>) {
        if !self.active() {
            return;
        }
        self.debounce = None;
        let Some(save) = self.content.buffer.begin(&self.content.text, recreate) else {
            return;
        };
        let client = self.client.clone();
        let path = self.location.path.clone();
        self.loading = None;
        self.backup(false, cx);
        let document = cx.entity();
        let generation = self.rename.generation;
        cx.spawn(async move |_, cx| {
            let current = document.read_with(cx, |this, _| {
                this.active() && this.rename.generation == generation
            });
            let result = if current {
                desktop_core::spawn(save.send(client, path))
                    .await
                    .unwrap_or_else(|err| Err(Issue::Failure(err.to_string())))
            } else {
                return document.update(cx, |this, cx| this.resume_after_save(cx));
            };
            document.update(cx, |this, cx| {
                if this.rename.generation != generation {
                    this.resume_after_save(cx);
                    return;
                }
                if !this.active() {
                    return;
                }
                let again = this.content.finish(result);
                if again && this.content.buffer.can_autosave() {
                    this.save(false, cx);
                } else {
                    this.backup(false, cx);
                    this.poll_if_needed(cx);
                }
                cx.notify();
            });
        })
        .detach();
        cx.notify();
    }

    pub(super) fn resolve(
        &mut self,
        version: &str,
        revision: u64,
        keep: bool,
        cx: &mut Context<Self>,
    ) {
        if !self.active()
            || self.content.revision != revision
            || !matches!(&self.content.buffer.issue, Some(Issue::Conflict(latest)) if latest.version == version)
        {
            return;
        }
        self.loading = None;
        self.content.resolve(keep);
        if keep && self.content.buffer.can_save(false) {
            self.save(false, cx);
        } else {
            self.backup(false, cx);
        }
        cx.notify();
    }
}
