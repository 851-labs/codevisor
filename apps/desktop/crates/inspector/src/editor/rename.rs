use super::*;

#[derive(Default)]
pub(super) struct Rename {
    pub generation: u64,
    running: bool,
    next: Option<DraftFile>,
}

impl Rename {
    pub fn pending(&self) -> bool {
        self.running || self.next.is_some()
    }
}

impl Source {
    pub fn follow_rename(
        &mut self,
        location: Location,
        draft: Option<DraftFile>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.location.path == location.path {
            return;
        }
        self.rename.generation = self.rename.generation.wrapping_add(1);
        self.loading = None;
        self.watch = None;
        self.debounce = None;
        self.backup_work = None;
        self.reviewing = None;
        self.viewer = None;
        self.message = None;
        let syntax = language(location.name());
        if language(self.location.name()) != syntax {
            self.editor
                .update(cx, |editor, cx| editor.set_highlighter(syntax, cx));
        }
        self.location = location;
        self.buffer.retarget(&self.location.path);
        self.kind = Kind::media(self.location.name());
        if self.kind.is_some_and(|kind| kind != Kind::Svg) && !self.buffer.dirty {
            self.buffer = Buffer::default();
        }
        self.preview =
            !self.buffer.dirty && (self.kind.is_some() || self.preview && self.can_preview());
        self.rename.next = draft;
        self.move_backup(window, cx);
        cx.notify();
    }

    pub(super) fn move_backup(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.rename.running {
            return;
        }
        let (Some(old), Some(next)) = (self.draft.clone(), self.rename.next.take()) else {
            self.resume_document(window, cx);
            return;
        };
        self.rename.running = true;
        self.backup_error = None;
        // A host can replace the pane immediately after updating its descriptor.
        // Keep the shared document alive through consecutive folder renames.
        let source = cx.entity();
        cx.spawn_in(window, async move |_, cx| {
            let destination = next.clone();
            let result = tokio::task::spawn_blocking(move || old.relocate(&destination)).await;
            let _ = cx.update(|window, cx| {
                source.update(cx, |this, cx| {
                    this.rename.running = false;
                    if matches!(result, Ok(Ok(()))) {
                        this.draft = Some(next);
                        this.move_backup(window, cx);
                    } else {
                        this.rename.next.get_or_insert(next);
                        this.backup_error = Some("Couldn’t move the local backup. Autosave is paused to protect your drafts.");
                    }
                    cx.notify();
                })
            });
        })
        .detach();
    }

    fn resume_document(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if !self.active() {
            return;
        }
        if self.buffer.base.is_none() {
            self.restore(window, cx);
        } else {
            self.update_media(window, cx);
            self.refresh(window, cx);
        }
    }
}
