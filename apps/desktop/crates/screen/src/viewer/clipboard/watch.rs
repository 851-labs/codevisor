use super::changes::{Change, Changes};
use crate::{
    ScreenPane,
    clipboard::{ClipboardAction, LIMIT, Mode, Permit},
    session::{Access, Command, Snapshot},
};
use desktop_ui::clipboard::ClipboardObserver;
use gpui::{App, ClipboardItem, Context, Task, Window};
use std::{
    sync::Arc,
    time::{Duration, Instant},
};

struct Control {
    owner: Arc<()>,
    request: u64,
    ready: bool,
    since: Instant,
}

impl Control {
    fn permit(&self) -> Permit {
        Permit::new(self.request, &self.owner)
    }

    fn observe(&mut self, view: &Snapshot) -> bool {
        if self.permit().active(view) {
            self.ready = true;
            return true;
        }
        !self.ready
            && view.may_use_clipboard()
            && view.request == Some(self.request)
            && !view.sharing.active()
            && self.since.elapsed() < Duration::from_secs(3)
    }
}

struct Session {
    start: Instant,
    display: Option<String>,
    control: Option<Control>,
}

impl Session {
    fn new(view: &Snapshot) -> Option<Self> {
        Some(Self {
            start: view.connected_at?,
            display: view.selected.clone(),
            control: None,
        })
    }

    fn observe(&mut self, view: &Snapshot) -> bool {
        view.live()
            && view.connected_at == Some(self.start)
            && view.selected == self.display
            && view.pending().is_none()
            && view.sharing.available()
            && !matches!(view.access, Access::Denied(_))
            && self
                .control
                .as_mut()
                .is_none_or(|current| current.observe(view))
    }

    fn resume(&mut self, view: &Snapshot) -> Option<Permit> {
        if self.control.is_some()
            || !self.observe(view)
            || !view.may_use_clipboard()
            || view.clipboard_busy
            || view.sharing.active()
        {
            return None;
        }
        let control = Control {
            owner: Arc::new(()),
            request: view.request?,
            ready: false,
            since: Instant::now(),
        };
        let permit = control.permit();
        self.control = Some(control);
        Some(permit)
    }
}

pub(crate) struct SharedClipboard {
    observer: ClipboardObserver,
    session: Session,
    changes: Changes,
    _poll: Task<()>,
}

struct Read {
    text: Task<Option<String>>,
    version: u64,
    permit: Permit,
}

impl SharedClipboard {
    pub fn connected(&self) -> bool {
        self.session
            .control
            .as_ref()
            .is_some_and(|status| status.ready)
    }

    pub fn pause(&mut self) {
        self.session.control = None;
    }
}

impl ScreenPane {
    fn focused_control(&self, window: &Window) -> bool {
        self.clipboard_access()
            && window.is_window_active()
            && self.focus.is_focused(window)
            && self.settings.is_none()
    }

    pub(super) fn start_sharing(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if !self.focused_control(window) || !self.can_link() {
            return;
        }
        let Some(mut session) = Session::new(&self.view) else {
            return;
        };
        let Some(permit) = session.resume(&self.view) else {
            return;
        };
        let Some((version, observer)) = ClipboardObserver::new(window, cx)
            .and_then(|observer| Some((observer.version()?, observer)))
        else {
            self.alert = Some("Automatic clipboard sharing is unavailable on this display.".into());
            return;
        };
        if !self.try_send(Command::ShareClipboard(Some(Mode::Link(permit)))) {
            self.alert = Some("Couldn’t start sharing. Request control and try again.".into());
            return;
        }
        let poll = cx.spawn_in(window, async move |weak, cx| {
            loop {
                cx.background_executor()
                    .timer(Duration::from_millis(180))
                    .await;
                match weak.update_in(cx, |pane, window, cx| pane.clipboard_tick(window, cx)) {
                    Ok(Some(read)) => {
                        let text = read.text.await;
                        if weak
                            .update_in(cx, |pane, window, _| {
                                pane.publish_text(read.permit, read.version, text, window)
                            })
                            .is_err()
                        {
                            break;
                        }
                    }
                    Ok(None) => (),
                    Err(_) => break,
                }
            }
        });
        self.shared_clipboard = Some(SharedClipboard {
            observer,
            session,
            changes: Changes::new(version),
            _poll: poll,
        });
    }

    pub(crate) fn stop_sharing(&mut self) {
        if self
            .shared_clipboard
            .take()
            .and_then(|share| share.session.control)
            .is_some()
        {
            self.send(Command::ShareClipboard(None));
        }
    }

    pub(crate) fn observe_sharing(&mut self, view: &Snapshot) {
        if self.menu == Some("Share Clipboard")
            && (!view.may_use_clipboard()
                || view.request != self.view.request
                || view.connected_at != self.view.connected_at
                || view.selected != self.view.selected
                || view.sharing.active()
                || !view.sharing.available())
        {
            self.menu = None;
        }
        if let Some(share) = &mut self.shared_clipboard
            && (!self.visible || !self.control || !share.session.observe(view))
        {
            self.stop_sharing();
        }
    }

    fn clipboard_tick(&mut self, window: &Window, cx: &mut Context<Self>) -> Option<Read> {
        if !self.focused_control(window) {
            return None;
        }
        let share = self.shared_clipboard.as_mut()?;
        if !share.session.observe(&self.view) {
            self.stop_sharing();
            cx.notify();
            return None;
        }
        if let Some(permit) = share.session.resume(&self.view) {
            if !self.try_send(Command::ShareClipboard(Some(Mode::Link(permit)))) {
                self.shared_clipboard = None;
                cx.notify();
            }
            return None;
        }
        let control = share.session.control.as_ref()?;
        if !control.ready || self.view.clipboard_busy {
            return None;
        }
        let version = share.observer.version()?;
        match share.changes.next(version, self.view.sharing.latest()) {
            Change::None => None,
            Change::Read => Some(Read {
                text: share.observer.read_plain_text(
                    version,
                    Arc::downgrade(&control.owner),
                    LIMIT,
                    cx,
                ),
                permit: control.permit(),
                version,
            }),
            Change::Write(text) => {
                if share.observer.version() == Some(version) {
                    share.changes.wrote(text);
                    write(text, cx);
                }
                None
            }
        }
    }

    fn publish_text(
        &mut self,
        permit: Permit,
        version: u64,
        text: Option<String>,
        window: &Window,
    ) {
        if !self.focused_control(window) || !permit.active(&self.view) || self.view.clipboard_busy {
            return;
        }
        let Some(share) = &mut self.shared_clipboard else {
            return;
        };
        if share.observer.version() != Some(version) {
            return;
        }
        if let Some(text) = share
            .changes
            .read(version, self.view.sharing.latest(), text)
        {
            self.send(Command::Clipboard(ClipboardAction::Publish(permit, text)));
        }
    }
}

fn write(text: &str, cx: &mut App) {
    cx.write_to_clipboard(ClipboardItem::new_string(text.to_owned()));
}

#[cfg(test)]
mod tests;
