use super::{RunnerContent, valid_path};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::BTreeMap;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(untagged, deny_unknown_fields, rename_all_fields = "camelCase")]
pub(crate) enum RunnerReview {
    LegacyPath(String),
    Metadata {
        #[serde(skip_serializing_if = "Option::is_none")]
        mode: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        base: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        path: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        viewed: Option<BTreeMap<String, String>>,
        schema_version: u8,
    },
}

impl RunnerContent {
    pub(crate) fn review(metadata: &str, reopening: bool) -> Option<Self> {
        let review = match serde_json::from_str::<RunnerReview>(metadata).ok()? {
            RunnerReview::LegacyPath(_) => return None,
            RunnerReview::Metadata {
                schema_version: 1,
                path: Some(path),
                mode: None,
                base: None,
                viewed: None,
            } if reopening => RunnerReview::LegacyPath(path),
            review => review,
        };
        review.valid().then_some(Self::Review(Some(review)))
    }
}

impl RunnerReview {
    pub(super) fn valid(&self) -> bool {
        match self {
            Self::LegacyPath(path) => valid_path(path),
            Self::Metadata {
                mode,
                base,
                path,
                viewed,
                schema_version,
            } => {
                *schema_version == 1
                    && mode.as_deref().is_none_or(valid_mode)
                    && base.as_deref().is_none_or(valid_base)
                    && path.as_deref().is_none_or(valid_target)
                    && viewed.as_ref().is_none_or(|marks| {
                        marks.iter().all(|(path, fingerprint)| {
                            valid_relative_path(path) && valid_text(fingerprint)
                        })
                    })
            }
        }
    }

    pub(super) fn metadata(&self) -> String {
        match self {
            Self::LegacyPath(path) => json!({"schemaVersion":1, "path":path}).to_string(),
            Self::Metadata { .. } => serde_json::to_string(self).expect("valid review metadata"),
        }
    }
}

fn valid_mode(mode: &str) -> bool {
    matches!(
        mode,
        "branch" | "uncommitted" | "unstaged" | "staged" | "lastTurn"
    )
}

fn valid_base(base: &str) -> bool {
    valid_text(base) && !base.starts_with('-') && !base.contains(' ')
}

fn valid_target(path: &str) -> bool {
    path.strip_prefix('/').is_some_and(valid_relative_path)
}

fn valid_relative_path(path: &str) -> bool {
    valid_text(path)
        && !path.starts_with("~/")
        && path
            .split('/')
            .all(|part| !matches!(part, "" | "." | ".." | ".git"))
}

fn valid_text(value: &str) -> bool {
    !value.trim().is_empty() && !value.contains(char::is_control)
}
