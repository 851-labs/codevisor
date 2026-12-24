mod audio;
mod levels;
mod panel;
mod peer;
mod session;
mod signaling;
mod view;

pub use levels::{Level, Status};
pub use view::{banner, banner_for, toolbar, toolbar_with_avatar};

use desktop_core::{Client, ConnectionId};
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

#[derive(Clone)]
pub struct CallLauncher {
    client: Client,
    origin: CallOrigin,
    enabled: bool,
}

#[derive(Clone)]
struct CallOrigin {
    connection: ConnectionId,
    bot_id: Option<String>,
    target: CallTarget,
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
    Failed {
        origin: CallOrigin,
        message: Arc<str>,
    },
}

struct Call {
    portrait: Option<gpui::AnyView>,
    origin: CallOrigin,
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
        self.call().map(|call| &call.origin.target)
    }

    pub fn status(&self) -> Option<Status> {
        self.call().map(Call::status)
    }

    pub fn is_muted(&self) -> bool {
        self.call().is_some_and(Call::muted)
    }

    pub fn failure(&self, session_id: &str) -> Option<&str> {
        let (origin, message) = self.failed_call()?;
        origin
            .target
            .session_id
            .eq_ignore_ascii_case(session_id)
            .then_some(message.as_ref())
    }

    pub fn is_reconnecting(&self) -> bool {
        self.call()
            .is_some_and(|call| matches!(call.session, Session::Reconnecting { .. }))
    }

    pub fn failure_for(&self, server_id: &str, session_id: &str) -> Option<&str> {
        let (origin, message) = self.failed_call()?;
        origin
            .target
            .matches(server_id, session_id)
            .then_some(message.as_ref())
    }

    fn failed_call(&self) -> Option<(&CallOrigin, &Arc<str>)> {
        match &self.state {
            State::Failed { origin, message } => Some((origin, message)),
            _ => None,
        }
    }

    fn is_current_failure(&self, failure: &Arc<str>) -> bool {
        self.failed_call()
            .is_some_and(|(_, message)| Arc::ptr_eq(message, failure))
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
        let launcher = CallLauncher::new(client, target, voice_enabled, None);
        self.start_with_avatar(launcher, None, cx);
    }

    fn start_with_avatar(
        &mut self,
        launcher: CallLauncher,
        portrait: Option<gpui::AnyView>,
        cx: &mut Context<Self>,
    ) {
        if !launcher.can_start(self) {
            return;
        }
        self.drag = None;
        self.state = State::Idle;
        let (mute, control) = watch::channel(false);
        let (tx, mut rx) = watch::channel(Session::Connecting);
        let identity = control.clone();
        let worker = desktop_core::spawn(peer::run(
            launcher.client,
            launcher.origin.target.session_id.clone(),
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
            origin: launcher.origin,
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
        let Some(call) = self.call() else { return };
        self.state = match failure {
            Some(message) => State::Failed {
                origin: call.origin.clone(),
                message: message.into(),
            },
            None => State::Idle,
        };
        self.drag = None;
    }
}

impl CallLauncher {
    pub fn for_bot(client: Client, bot_id: &str, target: CallTarget, enabled: bool) -> Self {
        Self::new(client, target, enabled, Some(bot_id.to_ascii_lowercase()))
    }

    fn new(client: Client, target: CallTarget, enabled: bool, bot_id: Option<String>) -> Self {
        let origin = CallOrigin {
            connection: client.connection_id(),
            bot_id,
            target,
        };
        Self {
            client,
            origin,
            enabled,
        }
    }

    fn can_start(&self, center: &VoiceCallCenter) -> bool {
        center.can_start(&self.origin.target, self.enabled)
    }
}

impl CallOrigin {
    fn revalidate(
        &self,
        center: &VoiceCallCenter,
        current: Option<CallLauncher>,
    ) -> Option<CallLauncher> {
        current.filter(|next| self.matches(&next.origin) && next.can_start(center))
    }

    fn failure<'a>(&self, center: &'a VoiceCallCenter) -> Option<&'a Arc<str>> {
        let (origin, message) = center.failed_call()?;
        self.matches(origin).then_some(message)
    }

    fn matches(&self, other: &Self) -> bool {
        self.connection == other.connection
            && self.bot_id == other.bot_id
            && self
                .target
                .matches(&other.target.server_id, &other.target.session_id)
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

    fn client() -> Client {
        Client::new("http://127.0.0.1", None).unwrap()
    }

    fn target() -> CallTarget {
        CallTarget {
            server_id: "local".into(),
            session_id: "ABC".into(),
            name: "Bot".into(),
            is_archived: false,
        }
    }

    #[test]
    fn a_click_requires_the_same_bot_and_connection_but_uses_the_current_roster_name() {
        let center = VoiceCallCenter::idle();
        let original = client();
        let origin = CallLauncher::for_bot(original.clone(), "bot", target(), true).origin;
        let resolve = |client: Client, id: &str, target: CallTarget, enabled| {
            origin.revalidate(
                &center,
                Some(CallLauncher::for_bot(client, id, target, enabled)),
            )
        };
        let mut renamed = target();
        renamed.name = "Renamed".into();
        renamed.session_id = "abc".into();
        let current = resolve(original.clone(), "BOT", renamed, true).unwrap();
        assert_eq!(current.origin.target.name, "Renamed");
        assert!(origin.revalidate(&center, None).is_none());
        assert!(resolve(client(), "bot", target(), true).is_none());
        assert!(resolve(original.clone(), "replacement", target(), true).is_none());
        assert!(resolve(original.clone(), "bot", target(), false).is_none());
        for unavailable in [
            CallTarget {
                server_id: "other".into(),
                ..target()
            },
            CallTarget {
                session_id: "other".into(),
                ..target()
            },
            CallTarget {
                is_archived: true,
                ..target()
            },
        ] {
            assert!(resolve(original.clone(), "bot", unavailable, true).is_none());
        }
    }

    #[test]
    fn calls_are_gated_and_failures_follow_only_the_called_chat() {
        let mut center = VoiceCallCenter::idle();
        let mut target = target();
        target.is_archived = true;
        assert!(!center.can_start(&target, true));
        target.is_archived = false;
        assert!(!center.can_start(&target, false));
        assert!(center.can_start(&target, true));
        let (mute, control) = watch::channel(false);
        let launcher = CallLauncher::for_bot(client(), "bot", target.clone(), true);
        center.state = State::Calling(Call {
            portrait: None,
            origin: launcher.origin.clone(),
            session: Session::Connecting,
            meter: Meter::default(),
            mute,
            _watch: Task::ready(()),
        });
        assert_eq!(center.status(), Some(Status::Connecting));
        let repeated = launcher.origin.revalidate(&center, Some(launcher.clone()));
        assert!(repeated.is_none());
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
        assert_eq!(
            launcher.origin.failure(&center).unwrap().as_ref(),
            "refused"
        );
    }

    #[test]
    fn the_banner_and_its_dismissal_are_scoped_to_the_failed_attempt() {
        let mut center = VoiceCallCenter::idle();
        let original = CallLauncher::for_bot(client(), "bot", target(), true);
        let failed = || State::Failed {
            origin: original.origin.clone(),
            message: "refused".into(),
        };
        center.state = failed();
        let message = original.origin.failure(&center).unwrap().clone();
        assert!(center.is_current_failure(&message));
        let replacement = CallLauncher::for_bot(original.client.clone(), "other", target(), true);
        let reconnected = CallLauncher::for_bot(client(), "bot", target(), true);
        assert!(replacement.origin.failure(&center).is_none());
        assert!(reconnected.origin.failure(&center).is_none());
        center.state = failed();
        assert!(!center.is_current_failure(&message));
    }
}
