use crate::{
    api::{Reply, Target},
    session::{Failure, Snapshot, Updates},
};
use std::sync::Arc;

impl Target {
    pub(crate) fn choose_display(
        &self,
        reply: &Reply,
        preferences: [Option<String>; 3],
    ) -> Result<Option<String>, Failure> {
        let vnc = reply.provider.as_deref() == Some("vnc");
        match self {
            Self::ComputerUse(_) => self
                .preview_display(reply)
                .map(Some)
                .ok_or_else(missing_preview),
            Self::Simulator(_) if vnc => Ok(None),
            Self::Simulator(_) => self
                .display_id()
                .filter(|id| {
                    matches!(reply.provider.as_deref(), None | Some("native"))
                        && reply.displays.iter().any(|display| &display.id == id)
                })
                .map(Some)
                .ok_or_else(missing_simulator),
            Self::Desktop => Ok(preferences
                .into_iter()
                .flatten()
                .find_map(|id| reply.displays.iter().find(|d| d.id == id))
                .or_else(|| vnc.then(|| reply.displays.first()).flatten())
                .map(|d| d.id.clone())),
        }
    }

    pub(crate) fn preview_display(&self, reply: &Reply) -> Option<String> {
        if !self.is_preview() || !matches!(reply.status.as_str(), "available" | "busy") {
            return None;
        }
        let target = self.display_id()?;
        let offered = match reply.provider.as_deref() {
            Some("vnc") => matches!(reply.displays.as_slice(), [display] if display.id == target),
            None | Some("native") => reply.displays.iter().any(|display| display.id == target),
            _ => false,
        };
        offered.then_some(target)
    }

    pub(crate) fn announce(&self, reply: Reply, updates: &Updates) -> Result<(), Failure> {
        if let Some(id) = self.display_id() {
            let redirected = reply.display.as_ref().is_some_and(|d| d.id != id);
            let missing = !reply.displays.is_empty() && !reply.displays.iter().any(|d| d.id == id);
            if redirected || missing {
                return Err(if self.is_preview() {
                    missing_preview()
                } else {
                    missing_simulator()
                });
            }
        }
        updates.send_modify(|snapshot| snapshot.announce(reply));
        Ok(())
    }
}

fn missing_preview() -> Failure {
    Failure {
        message: "The host did not offer this chat’s live view.".into(),
        action: None,
    }
}

fn missing_simulator() -> Failure {
    Failure {
        message: "The host did not offer the selected simulator.".into(),
        action: Some("Retry"),
    }
}

#[derive(Debug)]
pub(crate) struct DisplayRequest {
    pub id: Arc<str>,
    pub publish: bool,
}

impl DisplayRequest {
    pub fn new(id: String) -> Self {
        Self {
            id: id.into(),
            publish: true,
        }
    }
}

#[derive(Clone)]
pub(crate) struct DisplaySwitch {
    id: Arc<str>,
    name: String,
    previous: Option<String>,
    state: State,
}

#[derive(Clone)]
enum State {
    Switching,
    Confirmed,
    Failed(String),
}

impl DisplaySwitch {
    pub fn progress(&self) -> Option<String> {
        self.pending()
            .map(|_| format!("Switching to {}…", self.name))
    }

    pub fn failure(&self) -> Option<&str> {
        match &self.state {
            State::Failed(message) => Some(message),
            _ => None,
        }
    }

    fn pending(&self) -> Option<&str> {
        matches!(self.state, State::Switching).then_some(&self.id)
    }

    fn fail(&mut self, reason: Option<String>) {
        self.state =
            State::Failed(reason.unwrap_or_else(|| format!("Couldn't switch to {}.", self.name)));
    }
}

impl Snapshot {
    pub fn can_switch_to(&self, id: &str) -> bool {
        self.live() && self.picked() != Some(id) && self.displays.iter().any(|d| d.id == id)
    }

    pub fn switch_to(&mut self, id: Arc<str>) {
        let name = self
            .displays
            .iter()
            .find(|d| d.id == id.as_ref())
            .map_or_else(|| "the other display".into(), |d| d.name.clone());
        self.switching = Some(DisplaySwitch {
            id,
            name,
            previous: self.selected.clone(),
            state: State::Switching,
        });
    }

    pub fn pending(&self) -> Option<&str> {
        self.switching.as_ref().and_then(DisplaySwitch::pending)
    }

    pub fn picked(&self) -> Option<&str> {
        self.pending().or(self.selected.as_deref())
    }

    pub fn previous_display(&self) -> Option<&str> {
        let change = self.switching.as_ref()?;
        change.pending()?;
        change.previous.as_deref()
    }

    pub fn confirmed(&self) -> Option<&str> {
        let change = self.switching.as_ref()?;
        (matches!(change.state, State::Confirmed)
            && self.selected.as_deref() == Some(change.id.as_ref()))
        .then_some(&change.id)
    }

    pub fn has_request(&self, request: &DisplayRequest) -> bool {
        self.switching
            .as_ref()
            .is_some_and(|change| Arc::ptr_eq(&change.id, &request.id))
    }

    pub fn take_confirmation(
        &self,
        previous: &Self,
        request: &mut Option<DisplayRequest>,
    ) -> Option<DisplayRequest> {
        if !self.has_request(request.as_ref()?) {
            if !self.live() || self.connected_at != previous.connected_at {
                *request = None;
            }
            return None;
        }
        if self.live() && self.confirmed().is_some() {
            return request.take();
        }
        None
    }

    pub fn announce(&mut self, reply: Reply) {
        if !reply.displays.is_empty() {
            self.displays = reply.displays.into();
        }
        if let Some(unavailable) = reply.unavailable {
            self.unavailable = unavailable.into();
        }
        if reply.reason.as_deref() == Some("display-switching") {
            return;
        }
        if reply.reason.as_deref() == Some("display-unavailable") {
            if let Some(change) = &mut self.switching
                && change.pending().is_some()
            {
                change.fail(reply.message);
            }
            return;
        }
        if let Some(display) = reply.display {
            if let Some(change) = &mut self.switching
                && display.id == change.id.as_ref()
            {
                change.state = State::Confirmed;
            }
            self.selected = Some(display.id);
        }
        self.notice = reply.message;
    }

    pub fn settle_on_first_picture(&mut self) {
        let Some(change) = &mut self.switching else {
            return;
        };
        if change.pending().is_none() {
            return;
        }
        if self.selected.as_deref() != Some(change.id.as_ref()) {
            let problem = self.unavailable.iter().find(|d| d.id == change.id.as_ref());
            change.fail(problem.map(|d| d.problem.clone()));
        } else if self.provider == "VNC" {
            change.state = State::Confirmed;
        } else {
            self.selected.clone_from(&change.previous);
        }
    }

    pub fn expire_switch(&mut self) {
        if let Some(change) = &mut self.switching
            && change.pending().is_some()
        {
            change.fail(None);
        }
    }

    pub fn fall_back(&mut self) -> bool {
        if self.provider != "VNC" || self.live() || self.pending().is_none() {
            return false;
        }
        let Some(change) = &mut self.switching else {
            return false;
        };
        self.selected.clone_from(&change.previous);
        change.fail(None);
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn beat(id: &str, reason: Option<&str>) -> Reply {
        let display = json!({"id": id, "name": id, "width": 1024, "height": 768});
        serde_json::from_value(json!({
            "version": 1, "status": "viewing", "reason": reason,
            "display": display, "displays": [display],
        }))
        .unwrap()
    }

    #[test]
    fn a_simulator_never_follows_a_desktop_preference_or_a_redirect() {
        let target = Target::Simulator("B".into());
        let mut offer = beat("simulator:B", None);
        offer.status = "available".into();
        let selected = target
            .choose_display(&offer, [Some("left".into()), None, None])
            .unwrap();
        assert_eq!(selected.as_deref(), Some("simulator:B"));
        let mut other = beat("simulator:A", None);
        other.status = "available".into();
        assert!(target.choose_display(&other, Default::default()).is_err());
        let updates = Updates::new(Snapshot {
            selected,
            ..Snapshot::default()
        });
        assert!(target.announce(other, &updates).is_err());
        let heartbeat = serde_json::from_value(json!({
            "version": 1, "status": "viewing", "displays": []
        }))
        .unwrap();
        target.announce(heartbeat, &updates).unwrap();
        assert_eq!(updates.borrow().selected.as_deref(), Some("simulator:B"));
    }

    #[test]
    fn a_stale_or_in_progress_heartbeat_does_not_confirm_the_wrong_pick() {
        let mut view = Snapshot::default();
        view.announce(beat("left", None));
        view.switch_to("right".into());
        view.announce(beat("left", None));
        assert_eq!(view.picked(), Some("right"));
        assert_eq!(view.confirmed(), None);
        view.announce(beat("right", Some("display-switching")));
        assert_eq!(view.pending(), Some("right"));
        assert_eq!(view.selected.as_deref(), Some("left"));
        view.switch_to("left".into());
        view.announce(beat("right", None));
        assert_eq!(view.picked(), Some("left"));
        assert_eq!(view.confirmed(), None);
        view.announce(beat("left", None));
        assert_eq!(view.confirmed(), Some("left"));
        assert!(view.pending().is_none());
    }

    #[test]
    fn only_the_latest_local_request_can_publish_a_display_and_only_once() {
        let mut view = Snapshot {
            phase: crate::session::Phase::Live,
            ..Snapshot::default()
        };
        let current = DisplayRequest::new("right".into());
        let token = current.id.clone();
        let mut request = Some(current);
        view.switch_to("right".into());
        view.announce(beat("right", None));
        assert!(view.take_confirmation(&view, &mut request).is_none());
        view.announce(beat("left", None));
        view.switch_to(token);
        view.announce(beat("right", Some("display-unavailable")));
        assert_eq!(view.selected.as_deref(), Some("left"));
        assert!(view.take_confirmation(&view, &mut request).is_none());
        view.announce(beat("right", None));
        let confirmed = view.take_confirmation(&view, &mut request).unwrap();
        assert_eq!(confirmed.id.as_ref(), "right");
        assert!(confirmed.publish);
        view.phase = crate::session::Phase::Reconnecting;
        assert!(view.take_confirmation(&view, &mut request).is_none());
        view.phase = crate::session::Phase::Live;
        assert!(view.take_confirmation(&view, &mut request).is_none());
    }

    #[test]
    fn a_reconnect_drops_unread_commands_but_preserves_an_acknowledged_switch() {
        let previous = Snapshot {
            phase: crate::session::Phase::Live,
            ..Snapshot::default()
        };
        let mut live = Snapshot {
            connected_at: Some(std::time::Instant::now()),
            ..previous.clone()
        };
        let mut unread = Some(DisplayRequest::new("right".into()));
        assert!(live.take_confirmation(&previous, &mut unread).is_none());
        assert!(unread.is_none());

        let mut acknowledged = DisplayRequest::new("right".into());
        acknowledged.publish = false;
        live.switch_to(acknowledged.id.clone());
        let mut request = Some(acknowledged);
        assert!(live.take_confirmation(&previous, &mut request).is_none());
        live.announce(beat("right", None));
        let confirmed = live.take_confirmation(&previous, &mut request).unwrap();
        assert!(!confirmed.publish);
        assert!(request.is_none());
    }

    #[test]
    fn failed_and_timed_out_switches_can_be_confirmed_late() {
        for expired in [false, true] {
            let mut view = Snapshot::default();
            view.announce(beat("left", None));
            view.switch_to("right".into());
            if expired {
                view.expire_switch();
            } else {
                let mut reply = beat("left", Some("display-unavailable"));
                reply.message = Some("Unplugged".into());
                view.announce(reply);
                assert!(view.notice.is_none());
                assert_eq!(
                    view.switching.as_ref().unwrap().failure(),
                    Some("Unplugged")
                );
            }
            view.announce(beat("left", None));
            assert_eq!(view.picked(), Some("left"));
            assert!(view.switching.as_ref().unwrap().failure().is_some());
            view.announce(beat("right", None));
            assert_eq!(view.confirmed(), Some("right"));
        }
    }

    #[test]
    fn native_reconnect_waits_for_the_host_to_identify_the_display() {
        let mut view = Snapshot {
            selected: Some("left".into()),
            provider: "v2",
            ..Snapshot::default()
        };
        view.switch_to("right".into());
        view.selected = Some("right".into());
        view.settle_on_first_picture();
        assert_eq!(view.confirmed(), None);
        assert_eq!(view.pending(), Some("right"));
        assert_eq!(view.selected.as_deref(), Some("left"));
        view.announce(beat("right", None));
        assert_eq!(view.confirmed(), Some("right"));
    }

    #[test]
    fn a_reconnecting_viewer_returns_to_the_last_display_once_on_failure() {
        let mut view = Snapshot {
            selected: Some("left".into()),
            provider: "VNC",
            ..Snapshot::default()
        };
        view.switch_to("right".into());
        view.selected = Some("right".into());
        assert!(view.fall_back());
        assert_eq!(view.picked(), Some("left"));
        assert!(!view.fall_back());
        view.settle_on_first_picture();
        assert_eq!(view.confirmed(), None);
        view.switch_to("right".into());
        view.selected = Some("right".into());
        view.settle_on_first_picture();
        assert_eq!(view.confirmed(), Some("right"));
        assert!(!view.fall_back());
    }
}
