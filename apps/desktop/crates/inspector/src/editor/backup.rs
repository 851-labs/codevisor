use super::*;

impl Source {
    pub(super) fn active(&self) -> bool {
        !self.rename.pending() && self.draft.as_ref().is_none_or(DraftFile::active)
    }

    pub(super) fn restore(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(file) = self.draft.clone() else {
            self.refresh(window, cx);
            return;
        };
        self.loading = Some(desktop_ui::run_in(
            window,
            cx,
            async move { Ok(tokio::task::spawn_blocking(move || file.load()).await??) },
            |this, result, window, cx| {
                this.loading = None;
                if !this.active() {
                    return;
                }
                match result {
                    Ok(Some(draft)) => {
                        if this.buffer.recover(draft.base, &draft.text) {
                            cx.emit(FileRoute::Pin(this.location.path.clone()));
                        }
                        this.preview = false;
                        this.editor.update(cx, |editor, cx| {
                            editor.set_value(draft.text.to_string(), window, cx)
                        });
                        this.position_after_load(window, cx);
                    }
                    Err(_) => {
                        this.backup_error = Some("Couldn’t read the local backup for this file.")
                    }
                    Ok(None) => {}
                }
                this.refresh(window, cx);
            },
        ));
    }

    // Stage cheap immutable snapshots immediately. Only serialize after typing
    // pauses, on a save boundary, or when the host drains the profile.
    pub(super) fn backup(&mut self, delayed: bool, cx: &mut Context<Self>) {
        if !self.active() {
            return;
        }
        let Some(file) = self.draft.clone() else {
            return;
        };
        file.capture(&self.buffer, self.editor.read(cx).text());
        self.backup_work = Some(cx.spawn(async move |weak, cx| {
            if delayed {
                cx.background_executor().timer(Duration::from_millis(300)).await;
            }
            let result = tokio::task::spawn_blocking(move || file.flush()).await;
            let _ = weak.update(cx, |this, cx| {
                this.backup_work = None;
                this.backup_error = match result {
                    Ok(Ok(())) => None,
                    _ => Some("Couldn’t back up your edits on this device. Keep this file open until autosave finishes."),
                };
                cx.notify();
            });
        }));
    }

    pub(super) fn release(&mut self, _: &mut App) {
        if !self.active() || (self.backup_work.is_none() && self.backup_error.is_none()) {
            return;
        }
        if let Some(file) = self.draft.clone() {
            tokio::task::spawn_blocking(move || file.flush());
        }
    }
}
