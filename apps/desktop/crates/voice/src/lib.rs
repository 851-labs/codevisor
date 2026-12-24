mod audio;
mod levels;
mod panel;
mod peer;
mod session;
mod signaling;
mod view;

pub use levels::{Level, Status};
pub use view::{banner, banner_for, toolbar, toolbar_with_avatar};

use desktop_core::Client;
use gpui::{AnyElement, AnyWindowHandle, App, Context, EventEmitter, Pixels, Point, Task};
use levels::Meter;
use session::Session;
use std::sync::Arc;
use tokio::sync::{Mutex, watch};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CallTarget {
    pub server_id: String,
    pub session_id: String,
    pub name: String,
    pub is_archived: bool,
}

#[derive(Clone, Copy, Debug, serde::Serialize, serde::Deserialize)]
pub struct PanelPosition {
    pub x: f32,
    pub y: f32,
}

pub struct OpenChat {
    pub server_id: String,
    pub session_id: String,
}

type Avatar = Box<dyn Fn(&CallTarget, &App) -> AnyElement>;

pub struct VoiceCallCenter {
    state: State,
    audio: Arc<Mutex<()>>,
    panel: Option<AnyWindowHandle>,
    anchor: Option<Point<Pixels>>,
    anchor_display: Option<gpui::DisplayId>,
    drag: Option<Point<Pixels>>,
    avatar: Option<Avatar>,
}

enum State {
    Idle,
    Calling(Call),
    Failed { target: CallTarget, message: String },
}

struct Call {
    portrait: Option<gpui::AnyView>,
    target: CallTarget,
    session: Session,
    meter: Meter,
    mute: watch::Sender<bool>,
    _watch: Task<()>,
}

impl EventEmitter<PanelPosition> for VoiceCallCenter {}
impl EventEmitter<OpenChat> for VoiceCallCenter {}

impl VoiceCallCenter {
    pub fn new(cx: &mut Context<Self>) -> Self {
        cx.on_app_quit(|this, _| {
            this.state = State::Idle;
            async {}
        })
        .detach();
        Self::idle()
    }

    fn idle() -> Self {
        Self {
            state: State::Idle,
            audio: Arc::default(),
            panel: None,
            anchor: None,
            anchor_display: None,
            drag: None,
            avatar: None,
        }
    }

    pub fn restore_position(&mut self, position: PanelPosition) {
        if position.x.is_finite() && position.y.is_finite() {
            self.anchor_display = None;
            self.anchor = Some(gpui::point(gpui::px(position.x), gpui::px(position.y)));
        }
    }

    pub fn set_avatar(&mut self, avatar: impl Fn(&CallTarget, &App) -> AnyElement + 'static) {
        self.avatar = Some(Box::new(avatar));
    }

    pub fn active(&self) -> Option<&CallTarget> {
        self.call().map(|call| &call.target)
    }

    pub fn status(&self) -> Option<Status> {
        self.call().map(Call::status)
    }

    pub fn is_muted(&self) -> bool {
        self.call().is_some_and(Call::muted)
    }

    pub fn failure(&self, session_id: &str) -> Option<&str> {
        match &self.state {
            State::Failed { target, message }
                if target.session_id.eq_ignore_ascii_case(session_id) =>
            {
                Some(message)
            }
            _ => None,
        }
    }

    pub fn is_reconnecting(&self) -> bool {
        self.call()
            .is_some_and(|call| matches!(call.session, Session::Reconnecting { .. }))
    }

    pub fn failure_for(&self, server_id: &str, session_id: &str) -> Option<&str> {
        match &self.state {
            State::Failed { target, message } if target.matches(server_id, session_id) => {
                Some(message)
            }
            _ => None,
        }
    }

    pub fn can_start(&self, target: &CallTarget, voice_enabled: bool) -> bool {
        voice_enabled
            && !target.is_archived
            && !self
                .active()
                .is_some_and(|bot| bot.matches(&target.server_id, &target.session_id))
    }

    pub fn start(
        &mut self,
        client: Client,
        target: CallTarget,
        voice_enabled: bool,
        cx: &mut Context<Self>,
    ) {
        self.start_with_avatar(client, target, voice_enabled, None, cx);
    }

    fn start_with_avatar(
        &mut self,
        client: Client,
        target: CallTarget,
        voice_enabled: bool,
        portrait: Option<gpui::AnyView>,
        cx: &mut Context<Self>,
    ) {
        if !self.can_start(&target, voice_enabled) {
            return;
        }
        self.drag = None;
        self.state = State::Idle;
        let (mute, control) = watch::channel(false);
        let (tx, mut rx) = watch::channel(Session::Connecting);
        let identity = control.clone();
        let worker = desktop_core::spawn(peer::run(
            client,
            target.session_id.clone(),
            control,
            self.audio.clone(),
            tx,
        ));
        let observer = cx.spawn(async move |weak, cx| {
            while rx.changed().await.is_ok() {
                if identity.has_changed().is_err() {
                    return;
                }
                let sample = rx.borrow_and_update().clone();
                if weak
                    .update(cx, |this, cx| this.update_session(sample, cx))
                    .is_err()
                {
                    return;
                }
            }
            let failure = match worker.await {
                Ok(result) => result.err().map(|e| e.to_string()),
                Err(_) => Some("The call couldn't start. Try again.".into()),
            };
            if identity.has_changed().is_ok() {
                let _ = weak.update(cx, |this, cx| this.finish(failure, cx));
            }
        });
        self.state = State::Calling(Call {
            portrait,
            target,
            session: Session::Connecting,
            meter: Meter::default(),
            mute,
            _watch: observer,
        });
        self.show_panel(cx);
        cx.notify();
    }

    pub fn toggle_mute(&mut self, cx: &mut Context<Self>) {
        if let State::Calling(call) = &mut self.state
            && call.session.since().is_some()
        {
            call.mute.send_modify(|muted| *muted = !*muted);
            call.update_meter();
            cx.notify();
        }
    }

    pub fn end(&mut self, cx: &mut Context<Self>) {
        self.finish(None, cx);
    }

    pub fn reset(&mut self, cx: &mut Context<Self>) {
        self.end(cx);
        self.dismiss_failure(cx);
        self.anchor = None;
        self.anchor_display = None;
        self.drag = None;
    }

    pub fn dismiss_failure(&mut self, cx: &mut Context<Self>) {
        if matches!(self.state, State::Failed { .. }) {
            self.state = State::Idle;
            cx.notify();
        }
    }

    fn call(&self) -> Option<&Call> {
        if let State::Calling(call) = &self.state {
            Some(call)
        } else {
            None
        }
    }

    fn update_session(&mut self, session: Session, cx: &mut Context<Self>) {
        let State::Calling(call) = &mut self.state else {
            return;
        };
        let previous = call.status();
        let was_live = call.session.since().is_some();
        call.session = session;
        call.update_meter();
        if !was_live || call.status() != previous {
            cx.notify();
        } else if let Some(panel) = self.panel {
            let _ = panel.update(cx, |_, window, _| window.refresh());
        }
    }

    fn finish(&mut self, failure: Option<String>, cx: &mut Context<Self>) {
        if self.active().is_none() {
            return;
        }
        self.disconnect(failure);
        if let Some(panel) = self.panel.take() {
            cx.defer(move |cx| {
                let _ = panel.update(cx, |_, window, _| window.remove_window());
            });
        }
        cx.notify();
    }

    fn disconnect(&mut self, failure: Option<String>) {
        let Some(target) = self.active() else { return };
        self.state = match failure {
            Some(message) => State::Failed {
                target: target.clone(),
                message,
            },
            None => State::Idle,
        };
        self.drag = None;
    }
}

impl CallTarget {
    fn matches(&self, server_id: &str, session_id: &str) -> bool {
        self.server_id == server_id && self.session_id.eq_ignore_ascii_case(session_id)
    }
}

impl Call {
    fn update_meter(&mut self) {
        self.meter.set(
            self.session.loudness(self.muted()),
            std::time::Instant::now(),
        );
    }

    fn muted(&self) -> bool {
        *self.mute.borrow()
    }

    fn status(&self) -> Status {
        self.session.status(self.muted())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn calls_are_gated_and_failures_follow_only_the_called_chat() {
        let mut center = VoiceCallCenter::idle();
        let mut target = CallTarget {
            server_id: "local".into(),
            session_id: "ABC".into(),
            name: "Bot".into(),
            is_archived: true,
        };
        assert!(!center.can_start(&target, true));
        target.is_archived = false;
        assert!(!center.can_start(&target, false));
        assert!(center.can_start(&target, true));
        let (mute, control) = watch::channel(false);
        center.state = State::Calling(Call {
            portrait: None,
            target: target.clone(),
            session: Session::Connecting,
            meter: Meter::default(),
            mute,
            _watch: Task::ready(()),
        });
        assert_eq!(center.status(), Some(Status::Connecting));
        target.session_id = "abc".into();
        assert!(!center.can_start(&target, true));
        target.server_id = "another".into();
        assert!(center.can_start(&target, true));
        target.session_id = "DEF".into();
        assert!(center.can_start(&target, true));
        center.disconnect(Some("refused".into()));
        assert!(control.has_changed().is_err());
        assert_eq!(center.status(), None);
        assert_eq!(center.failure("abc"), Some("refused"));
        assert_eq!(center.failure("DEF"), None);
        assert_eq!(center.failure_for("local", "abc"), Some("refused"));
        assert_eq!(center.failure_for("another", "abc"), None);
    }
}
