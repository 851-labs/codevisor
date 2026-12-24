use super::contract::{Details, Message};
use anyhow::{Result, ensure};
use serde::Deserialize;

pub(super) const PATH: &str = "/v1/events/socket?since=9007199254740991&sync=1";

#[derive(Default)]
pub(super) struct Cursor(Option<u64>);

pub(super) enum Change {
    None,
    Reload,
    Posted(Box<Message>),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Event {
    id: u64,
    server_id: String,
    kind: String,
    subject_id: String,
    previous_event_id: Option<u64>,
}

#[derive(Deserialize)]
struct Posted {
    payload: Payload,
}

#[derive(Deserialize)]
struct Payload {
    message: Message,
}

impl Cursor {
    pub fn decode(&mut self, bytes: &[u8], thread: &Details) -> Result<Change> {
        let event: Event = serde_json::from_slice(bytes)?;
        ensure!(
            event.server_id == thread.bot.server_id,
            "Thread server changed"
        );
        if event.kind == "snapshot_required" {
            return Ok(Change::Reload);
        }
        if event.kind == "keepalive" {
            ensure!(
                self.0.is_none_or(|id| id == event.id),
                "Missed thread updates"
            );
            return Ok(Change::None);
        }
        if let Some(last) = self.0 {
            if event.id <= last {
                return Ok(Change::None);
            }
            ensure!(
                event.previous_event_id == Some(last),
                "Missed thread updates"
            );
        }
        self.0 = Some(event.id);
        match event.kind.as_str() {
            "thread.message" if event.subject_id == thread.id => {
                let message = serde_json::from_slice::<Posted>(bytes)?.payload.message;
                ensure!(thread.accepts(&message), "Mismatched thread update");
                Ok(Change::Posted(Box::new(message)))
            }
            "bot.updated"
                if event.subject_id == thread.bot.id
                    || thread.peer.bot_id.as_deref() == Some(event.subject_id.as_str()) =>
            {
                Ok(Change::Reload)
            }
            _ => Ok(Change::None),
        }
    }
}
