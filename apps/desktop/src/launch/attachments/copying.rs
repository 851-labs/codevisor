use super::{Attachments, Field, Launcher, Owner, PendingFiles, Source, files};
use desktop_core::download_name::is_portable_component;
use desktop_ui::run;
use gpui::{Context, Task, Window};
use std::{path::PathBuf, sync::Arc};
use uuid::Uuid;

#[derive(Clone)]
pub(super) struct Ticket {
    pub(super) id: Uuid,
    pub(super) name: String,
}

impl Ticket {
    pub(super) fn new(source: &Source) -> Self {
        let name = match source {
            Source::File(path) => path.file_name().and_then(|name| name.to_str()),
            Source::Workspace(file) => Some(file.name()),
            Source::NamedImage(name, _) => Some(name.as_str()),
            Source::Image(_) => Some("Pasted Image"),
        };
        Self {
            id: Uuid::new_v4(),
            name: name
                .filter(|name| is_portable_component(name))
                .unwrap_or("Attachment")
                .to_owned(),
        }
    }
}

pub(super) struct Job {
    pub(super) ticket: Ticket,
    source: Source,
}

impl Job {
    pub(super) async fn prepare(self, directory: PathBuf) -> anyhow::Result<PendingFiles> {
        files::prepare(directory, vec![self.source])
            .await
            .map_err(|error| anyhow::anyhow!("Couldn’t attach {}. {error}", self.ticket.name))
    }
}

pub(super) struct Copying {
    pub(super) field: Field,
    pub(super) ticket: Ticket,
    pub(super) _task: Task<()>,
}

impl Attachments {
    pub(super) fn enqueue(&mut self, sources: impl IntoIterator<Item = Source>) {
        self.queued.extend(sources.into_iter().map(|source| Job {
            ticket: Ticket::new(&source),
            source,
        }));
    }

    pub(super) fn is_copying(&self, id: Uuid) -> bool {
        self.staging
            .as_ref()
            .is_some_and(|copy| copy.ticket.id == id)
    }

    pub(super) fn cancel_copy(&mut self, id: Uuid) -> bool {
        if self.is_copying(id) {
            self.staging = None;
            true
        } else if let Some(i) = self.queued.iter().position(|job| job.ticket.id == id) {
            self.queued.remove(i);
            true
        } else {
            false
        }
    }

    pub(super) fn tickets(&self) -> impl Iterator<Item = &Ticket> {
        self.staging
            .iter()
            .map(|copy| &copy.ticket)
            .chain(self.queued.iter().map(|job| &job.ticket))
    }
}

impl Launcher {
    pub(super) fn stage_next(&mut self, field: Field, cx: &mut Context<Self>) {
        if self.attachments.staging() {
            return;
        }
        let Some(job) = self.attachments.queued.pop_front() else {
            self.attachments.resume_chat();
            self.resume_after_staging(cx);
            return;
        };
        let ticket = job.ticket.clone();
        let id = ticket.id;
        let owner = self.attachments.owner(&self.draft);
        let task = run(
            cx,
            job.prepare(owner.directory.clone()),
            move |this, result, cx| {
                if !Arc::ptr_eq(&this.attachments.session, &owner.session)
                    || !this.attachments.is_copying(id)
                {
                    return;
                }
                this.attachments.staging = None;
                if !this.attachments.current(&owner, &this.draft)
                    || matches!(this.promotion, super::Promotion::Locked)
                {
                    this.attachments.queued.clear();
                    this.attachments.resume_chat();
                    return;
                }
                if let Err(error) = result.and_then(|pending| this.accept_files(pending, field, cx))
                {
                    let message = error.to_string();
                    match &mut this.attachments.error {
                        Some(previous) => {
                            previous.push(' ');
                            previous.push_str(&message);
                        }
                        None => this.attachments.error = Some(message),
                    }
                }
                this.stage_next(field, cx);
            },
        );
        self.attachments.staging = Some(Copying {
            field,
            ticket,
            _task: task,
        });
        cx.notify();
    }

    pub(super) fn remove_copy(
        &mut self,
        owner: &Owner,
        id: Uuid,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.can_edit_files()
            && self.attachments.preview.is_none()
            && self.attachments.current(owner, &self.draft)
            && self.attachments.cancel_copy(id)
        {
            self.stage_next(self.attachment_field(), cx);
            self.focus(window, cx);
            cx.notify();
        }
    }
}
