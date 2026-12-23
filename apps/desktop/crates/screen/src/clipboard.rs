use crate::session::Updates;
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::sync::Arc;
use uuid::Uuid;
pub enum ClipboardAction {
    Get,
    Send(String),
}

pub struct Transfer {
    id: Uuid,
    bytes: Vec<u8>,
    incoming: bool,
    expected: Option<usize>,
    next: usize,
}
const LIMIT: usize = 65536;
const CHUNK: usize = 2048;
impl Transfer {
    pub fn begin(action: ClipboardAction) -> (Self, Value) {
        let id = Uuid::new_v4();
        let (incoming, bytes, message) = match action {
            ClipboardAction::Get => (true, vec![], json!({"read":{"id":id}})),
            ClipboardAction::Send(text) => (
                false,
                text.clone().into_bytes(),
                json!({"begin":{"id":id,"bytes":text.len()}}),
            ),
        };
        (
            Self {
                id,
                bytes,
                incoming,
                expected: None,
                next: 0,
            },
            message,
        )
    }
    pub fn receive(active: &mut Option<Self>, msg: &Value, updates: &Updates) -> Option<Value> {
        let t = active.as_mut()?;
        let (kind, body) = msg.as_object()?.iter().next()?;
        let id = t.id;
        if Uuid::parse_str(body["id"].as_str()?).ok() != Some(id) {
            return None;
        }
        let mut response = None;
        let mut error = None;
        match kind.as_str() {
            "begin"
                if t.incoming
                    && t.expected.is_none()
                    && body["richContent"] != true
                    && body["bytes"].as_u64()? <= LIMIT as u64 =>
            {
                t.expected = Some(body["bytes"].as_u64()? as usize);
                return Some(json!({"ack":{"id":id,"nextIndex":0}}));
            }
            "chunk" if t.incoming && body["index"] == t.next => {
                let data = STANDARD.decode(body["data"].as_str()?).ok()?;
                if !data.is_empty()
                    && data.len() <= CHUNK
                    && t.bytes.len() + data.len() <= t.expected?
                {
                    t.bytes.extend(data);
                    t.next += 1;
                    return Some(json!({"ack":{"id":id,"nextIndex":t.next}}));
                }
                error = Some("Invalid clipboard data.".to_string());
            }
            "end" if t.incoming && t.expected == Some(t.bytes.len()) => {
                let text = String::from_utf8(std::mem::take(&mut t.bytes)).ok()?;
                updates.send_modify(|s| s.clipboard = Some(Arc::new(text)));
                response = Some(json!({"result":{"id":id}}));
            }
            "ack" if !t.incoming && body["nextIndex"] == t.next => {
                let index = t.next;
                t.next += 1;
                if let Some(chunk) = t.bytes.chunks(CHUNK).nth(index) {
                    return Some(
                        json!({"chunk":{"id":id,"index":index,"data":STANDARD.encode(chunk)}}),
                    );
                }
                return Some(json!({"end":{"id":id}}));
            }
            "result" => error = body["error"].as_str().map(String::from),
            _ => error = Some("Clipboard transfer cancelled.".into()),
        }
        *active = None;
        updates.send_modify(|s| {
            s.clipboard_busy = false;
            s.notice = error;
        });
        response
    }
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
            let id = reader.id;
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
}
