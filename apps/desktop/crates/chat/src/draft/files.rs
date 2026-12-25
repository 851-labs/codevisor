use super::{ComposerDraft, GoalMode, Upload};
use crate::{session::Attachment, staging::StagedFile};
use serde::{Deserialize, Deserializer, Serializer, ser::SerializeSeq};

#[derive(Deserialize)]
#[serde(untagged)]
enum Stored {
    Ready(Attachment),
    Local(Upload),
}

pub(super) fn deserialize<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Vec<Upload>, D::Error> {
    let files = Vec::<Stored>::deserialize(deserializer)?;
    Ok(files
        .into_iter()
        .map(|file| match file {
            Stored::Ready(value) => Upload::Completed(value),
            Stored::Local(value) => value,
        })
        .collect())
}

pub(super) fn serialize<S: Serializer>(files: &[Upload], serializer: S) -> Result<S::Ok, S::Error> {
    let mut list = serializer.serialize_seq(Some(files.len()))?;
    for file in files {
        match file {
            Upload::Completed(attachment) => list.serialize_element(attachment)?,
            other => list.serialize_element(other)?,
        }
    }
    list.end()
}

pub(super) fn attachment_notice(count: usize) -> Option<&'static str> {
    (count > crate::upload::MAX_FILES)
        .then_some("This draft has too many attachments. Remove some files before sending.")
}

impl ComposerDraft {
    pub(super) fn wake_uploads_ready(&self) -> bool {
        attachment_notice(self.attachments.len()).is_none()
            && self.attachments.iter().all(|file| {
                matches!(file, Upload::Completed(attachment)
                if !attachment.file_id.trim().is_empty() && !attachment.name.trim().is_empty())
            })
    }

    pub(crate) fn wake_uploads(&self) -> impl Iterator<Item = &Attachment> {
        self.attachments.iter().filter_map(|file| match file {
            Upload::Completed(file) => Some(file),
            _ => None,
        })
    }

    pub fn wake_files(&self) -> impl Iterator<Item = (&str, &str)> {
        self.wake_uploads()
            .map(|file| (file.file_id.as_str(), file.name.as_str()))
    }

    pub fn without_wake_file(&self, index: usize, id: &str) -> Option<Self> {
        if !matches!(self.attachments.get(index),Some(Upload::Completed(file)) if file.file_id==id)
        {
            return None;
        }
        let mut edited = self.clone();
        edited.attachments.remove(index);
        Some(edited)
    }

    pub fn with_staged_files(
        mut self,
        files: &[StagedFile],
        store: &crate::AttachmentStore,
    ) -> Option<Self> {
        if attachment_notice(self.attachments.len().saturating_add(files.len())).is_some() {
            return None;
        }
        for file in files {
            self.attachments.push(store.staged(file)?);
        }
        Some(self)
    }

    pub fn unsent(prompt: String, goal: bool, files: &[StagedFile], scope: &str) -> Self {
        Self {
            prompt,
            quote_links: Default::default(),
            attachments: files
                .iter()
                .cloned()
                .map(|file| Upload::Staged {
                    scope: scope.to_owned(),
                    file,
                })
                .collect(),
            goal: if goal { GoalMode::Armed } else { GoalMode::Off },
        }
    }

    pub fn staged_files(&self) -> impl Iterator<Item = &StagedFile> {
        self.attachments.iter().filter_map(Upload::staged)
    }
}
