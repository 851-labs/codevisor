use super::{Chip, Source, Transfer, gallery::Gallery};
use crate::{ChatPane, outbox::Message, session::Attachment};
use desktop_transcript::ComposerFile;
use gpui::{App, Context, EntityId, Window};
use uuid::Uuid;

#[derive(Clone, PartialEq, Eq)]
enum Original {
    Uploaded(String),
    Staged(Uuid),
    Selected(EntityId),
}

pub(crate) struct PendingFile<'a> {
    pub name: &'a str,
    pub image: Option<&'a std::sync::Arc<gpui::RenderImage>>,
    pub target: Option<PendingTarget>,
}

#[derive(Clone)]
pub(crate) struct PendingTarget {
    message: String,
    index: usize,
    original: Original,
}

impl Message<'_> {
    pub(crate) fn pending_file<'a>(&'a self, index: usize, cx: &'a App) -> Option<PendingFile<'a>> {
        let (name, image, original) = if self.chips.is_empty() {
            let file = self.attachments.get(index)?;
            let image = self
                .posters
                .get(index)
                .map(|poster| poster.read(cx))
                .filter(|chip| chip.matches_upload(file))
                .and_then(Chip::image);
            (file.name.as_str(), image, Some(Original::uploaded(file)))
        } else {
            let entity = self.chips.get(index)?;
            let file = entity.read(cx);
            (
                file.display_name(),
                file.image(),
                file.pending_original(entity.entity_id()),
            )
        };
        Some(PendingFile {
            name,
            image,
            target: original.map(|original| PendingTarget {
                message: self.id.to_owned(),
                index,
                original,
            }),
        })
    }
}

impl Original {
    fn uploaded(file: &Attachment) -> Self {
        Self::Uploaded(file.file_id.clone())
    }
}

impl Chip {
    fn matches_upload(&self, attachment: &Attachment) -> bool {
        self.attachment() == Some(attachment)
    }

    fn pending_original(&self, entity: EntityId) -> Option<Original> {
        if let Some(file) = self.attachment() {
            return Some(Original::uploaded(file));
        }
        if matches!(self.state, Transfer::Staged) && self.task.is_some() {
            return None;
        }
        match self.source.as_ref()? {
            Source::Staged(file) if self.store.is_some() => Some(Original::Staged(file.id)),
            Source::Path(_) | Source::Image(..) if self.error().is_none() => {
                Some(Original::Selected(entity))
            }
            _ => None,
        }
    }
}

impl PendingTarget {
    fn gallery(&self, message: Message<'_>, cx: &App) -> Option<Gallery> {
        if self.message != message.id || message.delivery.is_bot() {
            return None;
        }
        let current = message.pending_file(self.index, cx)?.target?;
        if current.original != self.original {
            return None;
        }
        if message.chips.is_empty() {
            return Some(Gallery {
                files: message
                    .attachments
                    .iter()
                    .map(|file| ComposerFile::Uploaded(file.into()))
                    .collect(),
                selected: self.index,
            });
        }
        Gallery::new(message.chips.iter().map(|file| file.read(cx)), self.index)
    }

    pub(crate) fn open(
        &self,
        chat: &mut ChatPane,
        window: &mut Window,
        cx: &mut Context<ChatPane>,
    ) {
        if chat.api.client.is_runner() || chat.bot.conversation() {
            return;
        }
        let gallery = chat
            .outbox
            .read(cx)
            .entries
            .messages()
            .find(|message| message.id == self.message)
            .and_then(|message| self.gallery(message, cx));
        if let Some(gallery) = gallery {
            chat.transcript.update(cx, |view, cx| {
                view.open_composer_attachments(gallery.files, gallery.selected, window, cx);
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{attachments::FileStore, staging::StagedFile};

    #[test]
    fn accepted_posters_must_still_refer_to_the_verified_upload() {
        let mut chip = Chip::interrupted("mountain.png".into());
        let file = chip.pending_attachment("bubble", 0);
        assert!(!chip.matches_upload(&file));
        chip.state = Transfer::Ready(file.clone());
        assert!(chip.matches_upload(&file));
        assert!(!chip.matches_upload(&Attachment {
            file_id: "another".into(),
            ..file.clone()
        }));
        assert!(!chip.matches_upload(&Attachment {
            size_bytes: file.size_bytes + 1,
            ..file
        }));
    }

    #[test]
    fn same_names_do_not_redirect_pending_clicks_across_staging_upload_and_retry() {
        let store = FileStore::new("chat".into(), "attachments".into(), || Ok(()), |_| None);
        let entity = EntityId::from(12);
        let mut chip = Chip::interrupted("report.md".into());
        assert!(chip.pending_original(entity).is_none());
        chip.replace_file("report.md".into());
        let selected = chip.pending_original(entity).unwrap();
        assert!(chip.pending_original(EntityId::from(18)).as_ref() != Some(&selected));
        chip.store = Some(store);
        let local = |id| {
            Source::Staged(StagedFile {
                id: Uuid::from_u128(id),
                name: "report.md".into(),
            })
        };
        chip.source = Some(local(1));
        let staged = chip.pending_original(entity).unwrap();
        assert!(staged != selected);
        chip.source = Some(local(2));
        assert!(chip.pending_original(entity).as_ref() != Some(&staged));
        let uploaded = chip.pending_attachment("message", 0);
        chip.state = Transfer::Ready(uploaded.clone());
        let ready = chip.pending_original(entity).unwrap();
        assert!(ready != staged);
        assert!(ready == Original::uploaded(&uploaded));
        chip.state = Transfer::Ready(Attachment {
            file_id: "replacement".into(),
            ..uploaded
        });
        assert!(chip.pending_original(entity).as_ref() != Some(&ready));
    }
}
