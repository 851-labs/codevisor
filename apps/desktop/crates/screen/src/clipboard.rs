use crate::session::Updates;
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::{sync::Arc, time::Duration};
use tokio::time::Instant;
use uuid::Uuid;

mod sharing;
pub(crate) use sharing::{Mode, Permit, Sharing, shareable};

pub const LIMIT: usize = 64 * 1024;
pub const MESSAGE_LIMIT: usize = 80 * 1024;
const ARCHIVE_LIMIT: usize = 32 * 1024 * 1024;
const CHUNK: usize = 2048;
const RICH_CHUNK: usize = 48 * 1024;
const TEXT: &[u8] = b"public.utf8-plain-text";

pub enum ClipboardAction {
    Get,
    Send(String),
    Publish(Permit, String),
}

enum State {
    Requested,
    Receiving { expected: usize, rich: bool },
    Sending { chunk: usize },
    AwaitingResult,
}

pub struct Transfer {
    id: String,
    shared_request: Option<u64>,
    publishing: Option<Permit>,
    bytes: Vec<u8>,
    state: State,
    next: usize,
    progress: Instant,
}

impl Transfer {
    pub fn begin(action: ClipboardAction) -> (Self, Value) {
        Self::start(action, false)
    }

    pub fn start(action: ClipboardAction, rich: bool) -> (Self, Value) {
        let id = Uuid::new_v4().to_string();
        let publishing = match &action {
            ClipboardAction::Publish(permit, _) => Some(permit.clone()),
            _ => None,
        };
        let (state, bytes, message) = match action {
            ClipboardAction::Get => (State::Requested, vec![], json!({"read":{"id":id}})),
            ClipboardAction::Send(text) | ClipboardAction::Publish(_, text) => {
                let (bytes, chunk) = if rich {
                    (archive(text.as_bytes()), RICH_CHUNK)
                } else {
                    (text.into_bytes(), CHUNK)
                };
                let mut msg = json!({"begin":{"id":id,"bytes":bytes.len()}});
                if rich {
                    msg["begin"]["richContent"] = json!(true);
                }
                (State::Sending { chunk }, bytes, msg)
            }
        };
        (
            Self {
                id,
                shared_request: None,
                publishing,
                bytes,
                state,
                next: 0,
                progress: Instant::now(),
            },
            message,
        )
    }

    pub fn cancel(
        active: &mut Option<Self>,
        updates: &Updates,
        reason: Option<String>,
    ) -> Option<Value> {
        let t = active.take()?;
        updates.send_modify(|s| {
            s.clipboard_busy = false;
            s.notice = reason;
        });
        Some(json!({"cancel":{"id":t.id}}))
    }

    pub fn deadline(&self) -> Instant {
        self.progress + Duration::from_secs(10)
    }

    pub fn expire(active: &mut Option<Self>, updates: &Updates, now: Instant) -> Option<Value> {
        if now < active.as_ref()?.deadline() {
            return None;
        }
        Self::cancel(
            active,
            updates,
            Some("Clipboard transfer timed out.".into()),
        )
    }

    pub fn receive(active: &mut Option<Self>, msg: &Value, updates: &Updates) -> Option<Value> {
        let object = msg.as_object()?;
        let (kind, body) = object.iter().next()?;
        let id = body["id"].as_str()?;
        if object.len() != 1 || Uuid::parse_str(id).is_err() {
            return None;
        }
        if kind == "read" {
            return Some(
                json!({"result":{"id":id,"error":"The viewer only sends text on request by its user."}}),
            );
        }
        if kind == "begin" && active.is_none() {
            return Self::begin_shared(active, body, id, updates);
        }
        let t = active.as_mut()?;
        if !id.eq_ignore_ascii_case(&t.id) {
            return None;
        }
        if t.publishing
            .as_ref()
            .is_some_and(|permit| !permit.active(&updates.borrow()))
        {
            return Self::cancel(active, updates, None);
        }
        t.progress = Instant::now();
        let mut response = None;
        let mut error = None;
        match kind.as_str() {
            "begin" if matches!(t.state, State::Requested) && t.accept(body) => {
                return Some(json!({"ack":{"id":id,"nextIndex":0}}));
            }
            "chunk" if t.append(body).is_some() => {
                return Some(json!({"ack":{"id":id,"nextIndex":t.next}}));
            }
            "ack" if body["nextIndex"] == t.next && matches!(t.state, State::Sending { .. }) => {
                return Some(t.send_next());
            }
            "end" => {
                let Some(text) = t.text() else {
                    return Self::cancel(
                        active,
                        updates,
                        Some("The remote clipboard has no valid plain text.".into()),
                    );
                };
                if let Some(request) = t.shared_request {
                    if !Sharing::deliver(updates, request, text) {
                        return Self::cancel(active, updates, None);
                    }
                } else {
                    updates.send_modify(|s| s.clipboard = Some(Arc::new(text)));
                }
                response = Some(json!({"result":{"id":id}}));
            }
            "result" if body["error"].is_string() || matches!(t.state, State::AwaitingResult) => {
                error = body["error"].as_str().map(String::from);
            }
            "cancel" => error = Some("Clipboard transfer cancelled.".into()),
            _ => return Self::cancel(active, updates, Some("Invalid clipboard transfer.".into())),
        }
        *active = None;
        updates.send_modify(|s| {
            s.clipboard_busy = false;
            s.notice = error;
        });
        response
    }

    fn accept(&mut self, body: &Value) -> bool {
        let rich = match body.get("richContent") {
            Some(Value::Bool(value)) => *value,
            None | Some(Value::Null) => false,
            _ => return false,
        };
        let limit = match (rich, self.shared_request) {
            (false, _) => LIMIT,
            (true, None) => ARCHIVE_LIMIT,
            (true, Some(_)) => LIMIT + 16 + TEXT.len(),
        };
        let Some(expected) = body["bytes"].as_u64().filter(|&n| n <= limit as u64) else {
            return false;
        };
        self.state = State::Receiving {
            expected: expected as usize,
            rich,
        };
        true
    }

    fn append(&mut self, body: &Value) -> Option<()> {
        let State::Receiving { expected, rich } = self.state else {
            return None;
        };
        if body["index"] != self.next {
            return None;
        }
        let limit = if rich { RICH_CHUNK } else { CHUNK };
        let encoded = body["data"].as_str()?;
        if encoded.len() > limit.div_ceil(3) * 4 {
            return None;
        }
        let data = STANDARD.decode(encoded).ok()?;
        if data.is_empty() || data.len() > limit || self.bytes.len() + data.len() > expected {
            return None;
        }
        self.bytes.extend(data);
        self.next += 1;
        Some(())
    }

    fn text(&mut self) -> Option<String> {
        let State::Receiving { expected, rich } = self.state else {
            return None;
        };
        if self.bytes.len() != expected {
            return None;
        }
        if rich {
            return unarchive(&self.bytes).map(String::from);
        }
        String::from_utf8(std::mem::take(&mut self.bytes)).ok()
    }

    fn send_next(&mut self) -> Value {
        let State::Sending { chunk } = self.state else {
            unreachable!()
        };
        let index = self.next;
        if let Some(data) = self.bytes.chunks(chunk).nth(index) {
            self.next += 1;
            return json!({"chunk":{"id":self.id,"index":index,"data":STANDARD.encode(data)}});
        }
        self.state = State::AwaitingResult;
        json!({"end":{"id":self.id}})
    }
}

fn archive(text: &[u8]) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(16 + TEXT.len() + text.len());
    for n in [1, 1, TEXT.len()] {
        bytes.extend((n as u32).to_be_bytes());
    }
    bytes.extend(TEXT);
    bytes.extend((text.len() as u32).to_be_bytes());
    bytes.extend(text);
    bytes
}

fn unarchive(mut bytes: &[u8]) -> Option<&str> {
    fn count(bytes: &mut &[u8]) -> Option<usize> {
        Some(u32::from_be_bytes(bytes.split_off(..4)?.try_into().ok()?) as usize)
    }
    let mut text = None;
    let items = count(&mut bytes)?;
    for _ in 0..items {
        let representations = count(&mut bytes)?;
        if representations == 0 {
            return None;
        }
        for _ in 0..representations {
            let n = count(&mut bytes)?;
            if !(1..=256).contains(&n) {
                return None;
            }
            let kind = bytes.split_off(..n)?;
            let length = count(&mut bytes)?;
            let data = bytes.split_off(..length)?;
            if kind == TEXT && text.is_none() {
                text = Some(std::str::from_utf8(data).ok()?);
            }
        }
    }
    text.filter(|_| bytes.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::Snapshot;

    #[test]
    fn accepts_only_requested_text_and_acknowledges_complete_chunks() {
        let updates = Updates::new(Snapshot::default());
        let (reader, request) = Transfer::begin(ClipboardAction::Get);
        let id = request["read"]["id"].clone();
        let mut active = Some(reader);
        let mut receive = |v| Transfer::receive(&mut active, &v, &updates);
        assert_eq!(receive(json!({"begin":{"id":Uuid::nil(),"bytes":3}})), None);
        assert_eq!(
            receive(json!({"begin":{"id":id,"bytes":3}})),
            Some(json!({"ack":{"id":id,"nextIndex":0}}))
        );
        assert_eq!(
            receive(json!({"chunk":{"id":id,"index":0,"data":"4pyT"}})),
            Some(json!({"ack":{"id":id,"nextIndex":1}}))
        );
        assert!(updates.borrow().clipboard.is_none());
        assert_eq!(
            receive(json!({"end":{"id":id}})),
            Some(json!({"result":{"id":id}}))
        );
        assert_eq!(updates.borrow().clipboard.as_deref().unwrap(), "✓");
        assert!(active.is_none());
    }

    #[test]
    fn oversized_or_out_of_order_data_never_reaches_local_clipboard() {
        let updates = Updates::new(Snapshot::default());
        for size in [LIMIT + 1, 3] {
            let (reader, _) = Transfer::begin(ClipboardAction::Get);
            let id = reader.id.clone();
            let mut active = Some(reader);
            Transfer::receive(
                &mut active,
                &json!({"begin":{"id":id,"bytes":size}}),
                &updates,
            );
            Transfer::receive(
                &mut active,
                &json!({"chunk":{"id":id,"index":2,"data":"4pyT"}}),
                &updates,
            );
            assert!(active.is_none());
            assert!(updates.borrow().clipboard.is_none());
        }
    }

    #[test]
    fn invalid_payload_releases_the_transfer_immediately() {
        let updates = Updates::new(Snapshot {
            clipboard_busy: true,
            ..Default::default()
        });
        let (reader, _) = Transfer::begin(ClipboardAction::Get);
        let id = reader.id.clone();
        let mut active = Some(reader);
        Transfer::receive(&mut active, &json!({"begin":{"id":id,"bytes":3}}), &updates);
        let response = Transfer::receive(
            &mut active,
            &json!({"chunk":{"id":id,"index":0,"data":"!!"}}),
            &updates,
        );
        assert!(active.is_none());
        assert!(!updates.borrow().clipboard_busy);
        assert_eq!(response.unwrap()["cancel"]["id"], json!(id));
        assert!(updates.borrow().clipboard.is_none());
    }
    #[test]
    fn relay_uses_big_endian_archives_and_rich_chunks() {
        let wire = hex::decode(concat!(
            "000000010000000100000016",
            "7075626c69632e757466382d706c61696e2d74657874",
            "00000003e29c93"
        ))
        .unwrap();
        assert_eq!(unarchive(&wire), Some("✓"));
        assert_eq!(archive("✓".as_bytes()), wire);
        assert!(unarchive(&wire[..wire.len() - 1]).is_none());
        assert!(unarchive(&[wire, vec![0]].concat()).is_none());

        let updates = Updates::new(Snapshot::default());
        let text = "x".repeat(RICH_CHUNK);
        let (sender, begin) = Transfer::start(ClipboardAction::Send(text.clone()), true);
        assert_eq!(begin["begin"]["richContent"], true);
        let id = sender.id.clone();
        let mut outgoing = Some(sender);
        let (mut reader, _) = Transfer::begin(ClipboardAction::Get);
        reader.id = id.clone();
        let mut incoming = Some(reader);
        let mut message = begin;
        for index in 0..=2 {
            let ack = Transfer::receive(&mut incoming, &message, &updates).unwrap();
            assert_eq!(ack["ack"]["nextIndex"], index);
            message = Transfer::receive(&mut outgoing, &ack, &updates).unwrap();
        }
        assert_eq!(message["end"]["id"], json!(id));
        assert!(updates.borrow().clipboard.is_none());
        let result = Transfer::receive(&mut incoming, &message, &updates).unwrap();
        Transfer::receive(&mut outgoing, &result, &updates);
        assert!(incoming.is_none() && outgoing.is_none());
        assert_eq!(updates.borrow().clipboard.as_deref(), Some(&text));
    }
}
