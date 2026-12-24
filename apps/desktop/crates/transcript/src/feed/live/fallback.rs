use super::{Api, Event};
use desktop_core::ConnectionId;
use serde_json::Value;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ModelFallback {
    pub connection_id: ConnectionId,
    pub session_id: String,
    pub server_id: String,
    pub cursor: u64,
    pub original: String,
    pub replacement: String,
}

fn model(value: &Value) -> Option<&str> {
    let id = value.as_str()?.trim();
    (!id.is_empty() && id.len() <= 512 && !id.chars().any(char::is_control)).then_some(id)
}

impl Event {
    pub(super) fn model_fallback(&self, api: &Api) -> Option<ModelFallback> {
        if self.kind != "session.updated"
            || !self.subject_id.eq_ignore_ascii_case(&api.session)
            || self.id == 0
        {
            return None;
        }
        let notice = self.payload.get("modelFallback")?;
        let server = self.envelope.get("serverId")?.as_str()?;
        if server.is_empty() || self.payload.get("serverId").is_some_and(|id| id != server) {
            return None;
        }
        let original = model(&notice["originalModel"])?;
        let replacement = model(&notice["fallbackModel"])?;
        (original != replacement).then(|| ModelFallback {
            connection_id: api.client.connection_id(),
            session_id: api.session.clone(),
            server_id: server.into(),
            cursor: self.id,
            original: original.to_owned(),
            replacement: replacement.to_owned(),
        })
    }
}
