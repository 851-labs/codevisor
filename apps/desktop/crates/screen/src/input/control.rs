use super::Input;
use crate::{
    ScreenPane,
    session::{Access, Command, Snapshot},
};
use gpui::Context;

#[derive(Default)]
pub(crate) struct Control {
    serial: u64,
    session: Option<std::time::Instant>,
    requesting: bool,
    pub granted: bool,
    pending: Vec<Input>,
}

impl Control {
    const LIMIT: usize = 64;

    pub fn active(&self) -> bool {
        self.requesting || self.granted
    }

    fn request(&mut self, session: Option<std::time::Instant>) -> Option<u64> {
        if self.active() {
            return None;
        }
        self.serial = self.serial.wrapping_add(1);
        self.session = session;
        self.requesting = true;
        Some(self.serial)
    }

    fn queue(&mut self, input: Input) -> bool {
        if !self.requesting {
            return false;
        }
        if matches!(input, Input::Move(..)) && matches!(self.pending.last(), Some(Input::Move(..)))
        {
            self.pending.pop();
        }
        if self.pending.len() >= Self::LIMIT {
            if let Some(i) = self.pending.iter().position(Input::transient) {
                self.pending.remove(i);
            } else {
                return false;
            }
        }
        self.pending.push(input);
        true
    }

    pub fn cancel(&mut self) {
        self.pending.clear();
        self.requesting = false;
        self.granted = false;
    }

    fn update(&mut self, next: &Snapshot) -> Vec<Input> {
        if !next.live()
            || self.session != next.connected_at
            || (self.granted && next.request != Some(self.serial))
        {
            self.cancel();
        } else if next.request == Some(self.serial) {
            match next.access {
                Access::Granted if self.requesting => {
                    self.requesting = false;
                    self.granted = true;
                    return std::mem::take(&mut self.pending);
                }
                Access::Denied(_) | Access::Viewing => self.cancel(),
                _ => {}
            }
        }
        Vec::new()
    }
}

impl ScreenPane {
    pub(crate) fn request_control(&mut self, cx: &mut Context<Self>) {
        if !self.simulator
            && self.visible
            && self.control
            && self.view.live()
            && !self.switching_display()
            && let Some(serial) = self.capture.request(self.view.connected_at)
        {
            if !self.try_send(Command::Control(Some(serial))) {
                self.capture.cancel();
            }
            cx.notify();
        }
    }

    pub(crate) fn accept_control(&mut self, next: &Snapshot) {
        if !self.simulator {
            for input in self.capture.update(next) {
                self.send(Command::Input(input));
            }
        }
        if !next.live() || (!self.simulator && !self.capture.active()) {
            self.clear_input();
        }
    }

    pub(crate) fn input(&mut self, event: Input) {
        if self.simulator || self.capture.granted {
            self.send(Command::Input(event));
        } else if self.capture.active() && !self.capture.queue(event) {
            self.capture.cancel();
            self.clear_input();
            self.send(Command::Control(None));
            self.alert = Some("Control took too long. Click the screen to try again.".into());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{input::Pointer, session::Phase};

    fn reply(serial: u64, access: Access) -> Snapshot {
        Snapshot {
            phase: Phase::Live,
            request: Some(serial),
            access,
            ..Default::default()
        }
    }
    const POINT: Pointer = Pointer { x: 0.25, y: 0.5 };

    #[test]
    fn first_click_survives_permission_round_trip_and_is_delivered_once() {
        let mut control = Control::default();
        let id = control.request(None).unwrap();
        assert_eq!(control.request(None), None);
        assert!(control.queue(Input::Button(POINT, 0, true, 2, 0)));
        for _ in 0..500 {
            assert!(control.queue(Input::Move(POINT, 0)));
        }
        assert!(control.queue(Input::Button(POINT, 0, false, 2, 0)));
        assert!(control.update(&reply(id, Access::Requesting)).is_empty());
        let grant = reply(id, Access::Granted);
        let queued = control.update(&grant);
        assert!(matches!(
            queued.as_slice(),
            [
                Input::Button(_, 0, true, 2, 0),
                Input::Move(..),
                Input::Button(_, 0, false, 2, 0)
            ]
        ));
        assert!(control.granted);
        assert!(control.update(&grant).is_empty());
    }

    #[test]
    fn a_coalesced_reconnect_cannot_keep_the_previous_lease() {
        let mut control = Control::default();
        let serial = control.request(None).unwrap();
        control.update(&reply(serial, Access::Granted));
        assert!(control.granted);
        control.update(&Snapshot {
            phase: Phase::Live,
            ..Default::default()
        });
        assert!(!control.active());
    }

    #[test]
    fn a_pending_click_cannot_follow_a_reconnect_even_if_snapshots_coalesce() {
        let mut control = Control::default();
        let start = std::time::Instant::now();
        let serial = control.request(Some(start)).unwrap();
        control.queue(Input::Button(POINT, 0, true, 1, 0));
        let resumed = Snapshot {
            connected_at: Some(start + std::time::Duration::from_secs(1)),
            ..reply(serial, Access::Granted)
        };
        assert!(control.update(&resumed).is_empty());
        assert!(!control.active());
        assert!(control.pending.is_empty());
    }

    #[test]
    fn stale_approval_blur_denial_and_disconnect_cannot_replay_pending_events() {
        let mut control = Control::default();
        let old = control.request(None).unwrap();
        control.queue(Input::Button(POINT, 1, true, 1, 0));
        control.cancel();
        assert!(control.update(&reply(old, Access::Granted)).is_empty());
        assert!(!control.active());
        let new = control.request(None).unwrap();
        control.queue(Input::Button(POINT, 2, true, 1, 0));
        assert!(control.update(&reply(old, Access::Granted)).is_empty());
        assert!(!control.granted);
        assert!(
            control
                .update(&reply(new, Access::Denied("Busy".into())))
                .is_empty()
        );
        assert!(!control.active());
        assert!(control.pending.is_empty());
        control.request(None);
        control.queue(Input::Move(POINT, 0));
        control.update(&Snapshot::default());
        assert!(!control.active());
    }
}
