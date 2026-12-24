use super::valid_id;
use serde::Deserialize;
use std::fmt;

#[derive(Clone, Deserialize, PartialEq, Eq)]
#[serde(try_from = "Notice")]
pub struct HarnessNotice {
    pub id: String,
    pub message: String,
}

#[derive(Deserialize)]
struct Notice {
    id: String,
    message: String,
}

impl TryFrom<Notice> for HarnessNotice {
    type Error = &'static str;

    fn try_from(notice: Notice) -> Result<Self, Self::Error> {
        let Notice { id, message } = notice;
        if !valid_id(&id)
            || id.len() > 128
            || message.trim().is_empty()
            || message.len() > 4096
            || message.contains(char::is_control)
        {
            return Err("Invalid harness notice");
        }
        Ok(Self { id, message })
    }
}

impl fmt::Debug for HarnessNotice {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("HarnessNotice").finish_non_exhaustive()
    }
}
