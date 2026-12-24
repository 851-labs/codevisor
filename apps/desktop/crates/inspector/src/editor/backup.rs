use super::*;

impl SharedDocument {
    pub(super) fn active(&self) -> bool {
        !self.rename.pending() && self.draft.as_ref().is_none_or(DraftFile::active)
    }

    pub(super) fn restore(&mut self, cx: &mut Context<Self>) {
        let Some(file) = self.draft.clone() else {
            self.refresh(cx);
            return;
        };
        self.loading = Some(desktop_ui::run(
            cx,
            async move { Ok(tokio::task::spawn_blocking(move || file.load()).await??) },
            |this, result, cx| {
                this.loading = None;
                if !this.active() {
                    return;
                }
                match result {
                    Ok(Some(draft)) => this.content.restore(draft),
                    Err(_) => {
                        this.backup_error = Some("Couldn’t read the local backup for this file.")
                    }
                    Ok(None) => {}
                }
                this.refresh(cx);
            },
        ));
    }

    pub(super) fn backup(&mut self, delayed: bool, cx: &mut Context<Self>) {
        if !self.active() {
            return;
        }
        let Some(file) = self.draft.clone() else {
            return;
        };
        file.capture(&self.content.buffer, &self.content.text);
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

    pub(super) fn retry_backup(&mut self, cx: &mut Context<Self>) {
        if self.rename.pending() {
            self.move_backup(cx);
        } else {
            self.backup(false, cx);
        }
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
