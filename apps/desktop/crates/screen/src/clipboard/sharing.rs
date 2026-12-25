use super::{LIMIT, State, Transfer};
use crate::session::{Access, Snapshot, Updates};
use serde_json::{Value, json};
use std::sync::{Arc, Weak};
use tokio::time::Instant;

#[derive(Clone)]
pub(crate) struct Permit {
    request: u64,
    owner: Weak<()>,
}

impl Permit {
    pub fn new(request: u64, owner: &Arc<()>) -> Self {
        Self {
            request,
            owner: Arc::downgrade(owner),
        }
    }

    pub fn active(&self, view: &Snapshot) -> bool {
        view.sharing_request() == Some(self.request)
            && matches!(&view.sharing, Sharing::Receiving(Mode::Link(active), _) if self.owner.ptr_eq(&active.owner))
    }
}

#[derive(Clone)]
pub(crate) enum Mode {
    Receive(u64),
    Link(Permit),
}

impl Mode {
    fn request(&self) -> Option<u64> {
        match self {
            Self::Receive(request) => Some(*request),
            Self::Link(permit) => permit.owner.upgrade().map(|_| permit.request),
        }
    }
}

impl super::ClipboardAction {
    pub fn allowed(&self, view: &Snapshot) -> bool {
        if view.clipboard_busy || !view.may_use_clipboard() {
            return false;
        }
        match self {
            Self::Publish(permit, text) => permit.active(view) && shareable(text),
            Self::Get | Self::Send(_) => view.sharing.manual(),
        }
    }
}

pub(crate) fn shareable(text: &str) -> bool {
    !text.is_empty() && text.len() <= LIMIT && !text.contains('\0')
}

#[derive(Clone, Default)]
pub(crate) enum Sharing {
    #[default]
    Manual,
    Unavailable,
    Off,
    Receiving(Mode, Option<Arc<String>>),
}

pub(crate) struct Stopped {
    pub sharing: bool,
    pub cancel: Option<Value>,
}

impl Sharing {
    pub fn available(&self) -> bool {
        matches!(self, Self::Off | Self::Receiving(..))
    }

    pub fn manual(&self) -> bool {
        matches!(self, Self::Manual | Self::Off)
    }

    pub fn active(&self) -> bool {
        matches!(self, Self::Receiving(..))
    }

    pub fn latest(&self) -> Option<&Arc<String>> {
        match self {
            Self::Receiving(_, text) => text.as_ref(),
            _ => None,
        }
    }

    pub fn start(updates: &Updates, mode: Mode) -> bool {
        updates.send_if_modified(|view| {
            if !matches!(view.sharing, Self::Off)
                || mode.request() != view.request
                || view.clipboard_busy
                || !view.may_use_clipboard()
            {
                return false;
            }
            view.clipboard = None;
            view.sharing = Self::Receiving(mode, None);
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

    fn set_latest(&mut self, value: Option<Arc<String>>) {
        if let Self::Receiving(_, ref_text) = self {
            *ref_text = value;
        }
    }

    pub(super) fn deliver(updates: &Updates, request: u64, text: String) -> bool {
        updates.send_if_modified(|view| {
            if view.sharing_request() != Some(request) || !shareable(&text) {
                return false;
            }
            view.sharing.set_latest(Some(Arc::new(text)));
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
        let Sharing::Receiving(mode, _) = &self.sharing else {
            return None;
        };
        self.request
            .filter(|request| self.may_use_clipboard() && mode.request() == Some(*request))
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
            publishing: None,
            bytes: Vec::new(),
            state: State::Requested,
            next: 0,
            progress: Instant::now(),
        };
        if !transfer.accept(body) {
            let error = "Only plain text up to 64 KiB can be shared.";
            updates.send_modify(|view| {
                view.sharing.set_latest(None);
                view.notice = Some(error.into());
            });
            return Some(json!({"result":{"id":id,"error":error}}));
        }
        *active = Some(transfer);
        updates.send_modify(|view| {
            view.clipboard_busy = true;
            view.sharing.set_latest(None);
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

    #[test]
    fn publishing_needs_a_live_explicit_link_to_this_grant() {
        let updates = controller();
        let owner = Arc::new(());
        let permit = Permit::new(10, &owner);
        let publish = || crate::clipboard::ClipboardAction::Publish(permit.clone(), "text".into());
        assert!(!publish().allowed(&updates.borrow()));
        assert!(Sharing::start(&updates, Mode::Receive(10)));
        assert!(!publish().allowed(&updates.borrow()));
        Sharing::stop(&mut None, &updates);
        assert!(!Sharing::start(&updates, Mode::Receive(11)));
        assert!(Sharing::start(&updates, Mode::Link(permit.clone())));
        assert!(publish().allowed(&updates.borrow()));
        assert!(!crate::clipboard::ClipboardAction::Get.allowed(&updates.borrow()));
        assert!(
            !crate::clipboard::ClipboardAction::Publish(permit.clone(), "x".repeat(LIMIT + 1))
                .allowed(&updates.borrow())
        );
        let other = Arc::new(());
        assert!(
            !crate::clipboard::ClipboardAction::Publish(Permit::new(10, &other), "x".into())
                .allowed(&updates.borrow())
        );
        updates.send_modify(|s| s.request = Some(11));
        assert!(!publish().allowed(&updates.borrow()));
        updates.send_modify(|s| s.request = Some(10));
        drop(owner);
        assert!(!publish().allowed(&updates.borrow()));
        assert!(Transfer::receive(&mut None, &begin(), &updates).is_none());
    }

    #[test]
    fn losing_focus_stops_sending_chunks_even_before_the_transport_releases_control() {
        let updates = controller();
        let owner = Arc::new(());
        let permit = Permit::new(10, &owner);
        assert!(Sharing::start(&updates, Mode::Link(permit.clone())));
        let (t, start) = Transfer::begin(crate::clipboard::ClipboardAction::Publish(
            permit,
            "a".repeat(LIMIT),
        ));
        let id = &start["begin"]["id"];
        let mut active = Some(t);
        let ack = |index| json!({"ack":{"id":id,"nextIndex":index}});
        assert!(Transfer::receive(&mut active, &ack(0), &updates).unwrap()["chunk"].is_object());
        drop(owner);
        assert_eq!(
            Transfer::receive(&mut active, &ack(1), &updates),
            Some(json!({"cancel":{"id":id}}))
        );
        assert!(active.is_none());
        assert!(!updates.borrow().clipboard_busy);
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
        assert!(Sharing::start(&updates, Mode::Receive(10)));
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
        assert!(!Sharing::start(&updates, Mode::Receive(10)));
        updates.send_modify(|s| s.access = Access::Granted);
        assert!(Sharing::start(&updates, Mode::Receive(10)));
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
        assert!(Sharing::start(&updates, Mode::Receive(10)));
        Transfer::receive(&mut active, &begin(), &updates);
        assert!(updates.borrow().clipboard_busy);
        let stopped = Sharing::stop(&mut active, &updates);
        assert_eq!(stopped.cancel, Some(json!({"cancel":{"id":ID}})));
        assert!(Sharing::start(&updates, Mode::Receive(10)));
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
        assert!(Sharing::start(&updates, Mode::Receive(10)));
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
