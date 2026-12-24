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

impl ComposerDraft {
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
