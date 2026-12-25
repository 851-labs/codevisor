use super::*;
use gpui_component::{WindowExt, notification::Notification};
use std::{io, path::Path};

impl SharedDocument {
    pub(super) fn active(&self) -> bool {
        !self.rename.pending() && self.draft.as_ref().is_none_or(DraftFile::active)
    }

    pub(super) fn restore(&mut self, cx: &mut Context<Self>) {
        let Some(file) = self.draft.clone() else {
            self.refresh(cx);
            return;
        };
        let load = move || (file.legacy_backup(), file.load());
        self.loading = Some(desktop_ui::run(
            cx,
            async move { Ok(tokio::task::spawn_blocking(load).await?) },
            |this, result, cx| {
                this.loading = None;
                if !this.active() {
                    return;
                }
                let draft = result.and_then(|(legacy, draft)| {
                    this.legacy_backup = legacy;
                    draft.map_err(Into::into)
                });
                match draft {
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

impl Source {
    pub(super) fn dismiss_legacy_backup(&mut self, cx: &mut Context<Self>) {
        self.document.update(cx, |doc, cx| {
            doc.legacy_backup = None;
            cx.notify();
        });
    }

    pub(super) fn save_legacy_copy(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let document = self.document.read(cx);
        let Some(backup) = document.legacy_backup.clone().filter(|_| document.active()) else {
            return;
        };
        let generation = document.rename.generation;
        let picker = desktop_ui::prompt_for_new_path(cx, Path::new("."), "Recovered draft.txt");
        let work = async move {
            let Ok(selected) = picker.await else {
                return Ok(None);
            };
            let Some(path) = selected? else {
                return Ok(None);
            };
            tokio::task::spawn_blocking(move || {
                backup.save_copy(&path)?;
                Ok(Some(path))
            })
            .await?
        };
        desktop_ui::run_in(window, cx, work, move |this, result, window, cx| {
            let document = this.document.read(cx);
            if !document.active() || document.rename.generation != generation {
                return;
            }
            match result {
                Ok(Some(path)) => {
                    this.dismiss_legacy_backup(cx);
                    cx.reveal_path(&path);
                }
                Ok(None) => {}
                Err(error) => {
                    let message = match error.downcast_ref::<io::Error>().map(io::Error::kind) {
                        Some(io::ErrorKind::AlreadyExists | io::ErrorKind::InvalidInput) => {
                            "Choose a new file outside the backup folder."
                        }
                        _ => "The original backup was left unchanged.",
                    };
                    window.push_notification(
                        Notification::error(message).title("Couldn’t Save Backup Copy"),
                        cx,
                    );
                }
            }
        })
        .detach();
    }
}
