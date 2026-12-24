use super::{LIMIT, State, Transfer};
use crate::session::{Access, Snapshot, Updates};
use serde_json::{Value, json};
use std::sync::Arc;
use tokio::time::Instant;

#[derive(Clone, Default)]
pub(crate) enum Sharing {
    #[default]
    Manual,
    Unavailable,
    Off,
    Receiving(Option<Arc<String>>),
}

pub(crate) struct Stopped {
    pub sharing: bool,
    pub cancel: Option<Value>,
}

impl Sharing {
    pub fn available(&self) -> bool {
        matches!(self, Self::Off | Self::Receiving(_))
    }

    pub fn manual(&self) -> bool {
        matches!(self, Self::Manual | Self::Off)
    }

    pub fn active(&self) -> bool {
        matches!(self, Self::Receiving(_))
    }

    pub fn latest(&self) -> Option<&Arc<String>> {
        match self {
            Self::Receiving(text) => text.as_ref(),
            _ => None,
        }
    }

    pub fn start(updates: &Updates) -> bool {
        updates.send_if_modified(|view| {
            if !matches!(view.sharing, Self::Off)
                || view.clipboard_busy
                || !view.may_use_clipboard()
            {
                return false;
            }
            view.clipboard = None;
            view.sharing = Self::Receiving(None);
            true
        })
    }

    pub fn stop(transfer: &mut Option<Transfer>, updates: &Updates) -> Stopped {
        let mut sharing = false;
        updates.send_if_modified(|view| {
            sharing = view.sharing.active();
            if sharing {
                view.sharing = Self::Off;
            }
            view.clipboard.take().is_some() || sharing
        });
        Stopped {
            sharing,
            cancel: Transfer::cancel(transfer, updates, None),
        }
    }

    pub(super) fn deliver(updates: &Updates, request: u64, text: String) -> bool {
        updates.send_if_modified(|view| {
            if view.sharing_request() != Some(request) || text.is_empty() || text.len() > LIMIT {
                return false;
            }
            view.sharing = Self::Receiving(Some(Arc::new(text)));
            true
        })
    }
}

impl Snapshot {
    pub fn may_use_clipboard(&self) -> bool {
        self.live()
            && self.pending().is_none()
            && self.access == Access::Granted
            && self.request.is_some()
    }

    fn sharing_request(&self) -> Option<u64> {
        self.request
            .filter(|_| self.sharing.active() && self.may_use_clipboard())
    }
}

impl Transfer {
    pub(super) fn begin_shared(
        active: &mut Option<Self>,
        body: &Value,
        id: &str,
        updates: &Updates,
    ) -> Option<Value> {
        let request = updates.borrow().sharing_request()?;
        let mut transfer = Self {
            id: id.to_owned(),
            shared_request: Some(request),
            bytes: Vec::new(),
            state: State::Requested,
            next: 0,
            progress: Instant::now(),
        };
        if !transfer.accept(body) {
            let error = "Only plain text up to 64 KiB can be shared.";
            updates.send_modify(|view| {
                view.sharing = Sharing::Receiving(None);
                view.notice = Some(error.into());
            });
            return Some(json!({"result":{"id":id,"error":error}}));
        }
        *active = Some(transfer);
        updates.send_modify(|view| {
            view.clipboard_busy = true;
            view.sharing = Sharing::Receiving(None);
        });
        Some(json!({"ack":{"id":id,"nextIndex":0}}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::Phase;

    const ID: &str = "A0AC0FFE-CAFE-4040-8444-000000000001";

    fn controller() -> Updates {
        Updates::new(Snapshot {
            phase: Phase::Live,
            access: Access::Granted,
            request: Some(10),
            sharing: Sharing::Off,
            ..Default::default()
        })
    }

    fn begin() -> Value {
        json!({"begin":{"id":ID,"bytes":3}})
    }

    fn chunk() -> Value {
        json!({"chunk":{"id":ID,"index":0,"data":"4pyT"}})
    }

    fn end() -> Value {
        json!({"end":{"id":ID}})
    }

    #[test]
    fn opted_in_text_is_offered_separately_from_a_manual_get_and_cleared_on_stop() {
        let updates = controller();
        let mut active = None;
        assert!(Transfer::receive(&mut active, &begin(), &updates).is_none());
        assert!(Sharing::start(&updates));
        let request = json!({"read":{"id":ID}});
        let refusal = Transfer::receive(&mut active, &request, &updates).unwrap();
        assert!(refusal["result"]["error"].is_string());
        assert_eq!(
            Transfer::receive(&mut active, &begin(), &updates),
            Some(json!({"ack":{"id":ID,"nextIndex":0}}))
        );
        assert_eq!(
            Transfer::receive(&mut active, &chunk(), &updates),
            Some(json!({"ack":{"id":ID,"nextIndex":1}}))
        );
        assert!(updates.borrow().sharing.latest().is_none());
        assert_eq!(
            Transfer::receive(&mut active, &end(), &updates),
            Some(json!({"result":{"id":ID}}))
        );
        assert_eq!(updates.borrow().sharing.latest().unwrap().as_str(), "✓");
        assert!(updates.borrow().clipboard.is_none());
        assert!(Sharing::stop(&mut active, &updates).sharing);
        assert!(updates.borrow().sharing.latest().is_none());
        assert!(Transfer::receive(&mut active, &begin(), &updates).is_none());
    }

    #[test]
    fn the_grant_must_cover_the_whole_transfer_even_if_control_is_granted_again() {
        let updates = controller();
        let mut active = None;
        updates.send_modify(|s| s.access = Access::Viewing);
        assert!(!Sharing::start(&updates));
        updates.send_modify(|s| s.access = Access::Granted);
        assert!(Sharing::start(&updates));
        Transfer::receive(&mut active, &begin(), &updates);
        Transfer::receive(&mut active, &chunk(), &updates);
        updates.send_modify(|s| s.request = Some(11));
        assert_eq!(
            Transfer::receive(&mut active, &end(), &updates),
            Some(json!({"cancel":{"id":ID}}))
        );
        assert!(!updates.borrow().clipboard_busy);
        assert!(updates.borrow().sharing.latest().is_none());
        assert!(updates.borrow().clipboard.is_none());
    }

    #[test]
    fn stopping_mid_transfer_cancels_it_and_late_packets_cannot_reopen_it() {
        let updates = controller();
        let mut active = None;
        assert!(Sharing::start(&updates));
        Transfer::receive(&mut active, &begin(), &updates);
        assert!(updates.borrow().clipboard_busy);
        let stopped = Sharing::stop(&mut active, &updates);
        assert_eq!(stopped.cancel, Some(json!({"cancel":{"id":ID}})));
        assert!(Sharing::start(&updates));
        assert!(Transfer::receive(&mut active, &chunk(), &updates).is_none());
        assert!(Transfer::receive(&mut active, &end(), &updates).is_none());
        assert!(updates.borrow().sharing.latest().is_none());
        assert!(updates.borrow().clipboard.is_none());
    }

    #[test]
    fn relay_archives_have_a_separate_small_limit_for_unrequested_copies() {
        use base64::{Engine, engine::general_purpose::STANDARD};
        let updates = controller();
        let mut active = None;
        assert!(Sharing::start(&updates));
        let header = |bytes| json!({"begin":{"id":ID,"richContent":true,"bytes":bytes}});
        assert!(Sharing::deliver(&updates, 10, "older copy".into()));
        let oversized = header(LIMIT * 2);
        let denied = Transfer::receive(&mut active, &oversized, &updates).unwrap();
        assert!(denied["result"]["error"].is_string());
        assert!(!updates.borrow().clipboard_busy);
        assert!(updates.borrow().sharing.latest().is_none());
        let wire = crate::clipboard::archive(b"remote");
        let data = json!({"chunk":{"id":ID,"index":0,"data":STANDARD.encode(&wire)}});
        Transfer::receive(&mut active, &header(wire.len()), &updates);
        Transfer::receive(&mut active, &data, &updates);
        Transfer::receive(&mut active, &end(), &updates);
        assert_eq!(
            updates.borrow().sharing.latest().unwrap().as_str(),
            "remote"
        );
        assert!(updates.borrow().clipboard.is_none());
    }
}
