use super::{Request, State, Status};
use crate::controls;
use gpui::{App, Context, IntoElement, Render, RenderOnce, Task, Window, prelude::*};
use gpui_component::{Disableable, Sizable, switch::Switch};
use std::time::Duration;

const TITLE: &str = "Open at login";

#[derive(IntoElement)]
pub(crate) struct OpenAtLogin;

impl RenderOnce for OpenAtLogin {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        // Dropping the row when leaving General also stops its local status checks.
        window.use_state(cx, LoginItem::new)
    }
}

struct LoginItem {
    state: State,
    task: Task<()>,
}

impl LoginItem {
    fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
        cx.observe_window_activation(window, |item, window, cx| {
            if window.is_window_active()
                && !matches!(item.state, State::Changing(_) | State::Ineligible(_))
            {
                item.task = Self::observe(Request::Refresh, cx);
            }
        })
        .detach();
        Self {
            state: State::Checking,
            task: Self::observe(Request::Refresh, cx),
        }
    }

    fn change(&mut self, enabled: &bool, _: &mut Window, cx: &mut Context<Self>) {
        if !self.state.can_change() {
            return;
        }
        self.state = State::Changing(*enabled);
        // Cancel the reader before applying a change so an earlier read cannot undo it.
        self.task = Self::observe(Request::Set(*enabled), cx);
        cx.notify();
    }

    fn observe(mut request: Request, cx: &mut Context<Self>) -> Task<()> {
        cx.spawn(async move |weak, cx| {
            loop {
                let result = cx.background_spawn(async move { request.run() }).await;
                let updated = weak.update(cx, |item, cx| item.finish(request, result, cx));
                if updated.is_err() || matches!(result, State::Ineligible(_)) {
                    return;
                }
                request = Request::Refresh;
                cx.background_executor().timer(Duration::from_secs(1)).await;
            }
        })
    }

    fn finish(&mut self, request: Request, result: State, cx: &mut Context<Self>) {
        let next = self.state.receiving(request, result);
        if next != self.state {
            self.state = next;
            cx.notify();
        }
        #[cfg(target_os = "macos")]
        if result.requests_approval(request) {
            super::macos::open_login_items();
        }
    }
}

impl State {
    #[cfg(any(target_os = "macos", test))]
    fn requests_approval(self, request: Request) -> bool {
        request == Request::Set(true) && self == Self::Current(Status::NeedsApproval)
    }

    fn receiving(self, request: Request, result: Self) -> Self {
        if request == Request::Refresh {
            match self {
                Self::Changing(_) => return self,
                // Keep the explanation until a retry or an external change.
                Self::ChangeFailed(value) if result == Self::Current(Status::Registered(value)) => {
                    return self;
                }
                _ => {}
            }
        }
        result
    }

    fn can_change(self) -> bool {
        match self {
            Self::Ineligible(_)
            | Self::Changing(_)
            | Self::Checking
            | Self::Current(Status::Unavailable(_)) => false,
            Self::ChangeFailed(_) | Self::Current(_) => true,
        }
    }

    fn checked(self) -> bool {
        match self {
            Self::Changing(value)
            | Self::ChangeFailed(value)
            | Self::Current(Status::Registered(value)) => value,
            _ => false,
        }
    }

    fn detail(self) -> &'static str {
        match self {
            Self::Ineligible(reason) | Self::Current(Status::Unavailable(reason)) => reason,
            #[cfg(any(target_os = "macos", test))]
            Self::Current(Status::NeedsApproval) => {
                "Allow Codevisor Rust Alpha in System Settings under Login Items."
            }
            Self::ChangeFailed(_) => {
                "Couldn’t change Open at login. Check your system settings and try again."
            }
            _ => "",
        }
    }
}

impl Render for LoginItem {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let control = Switch::new("open-at-login")
            .small()
            .accessibility_label(TITLE)
            .checked(self.state.checked())
            .disabled(!self.state.can_change())
            .on_change(cx.listener(Self::change));
        controls::line(TITLE, self.state.detail(), cx)
            .w_full()
            .child(control)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn approval_only_opens_login_items_for_an_explicit_enable_request() {
        let pending = State::Current(Status::NeedsApproval);
        assert!(!pending.checked());
        assert!(pending.can_change());
        assert!(!pending.requests_approval(Request::Refresh));
        assert!(!pending.requests_approval(Request::Set(false)));
        assert!(pending.requests_approval(Request::Set(true)));
        assert!(!State::ChangeFailed(false).requests_approval(Request::Set(true)));
    }

    #[test]
    fn refresh_cannot_revert_a_pending_switch_or_hide_a_failed_change() {
        let off = State::Current(Status::Registered(false));
        let on = State::Current(Status::Registered(true));
        let pending = State::Changing(true).receiving(Request::Refresh, off);
        assert!(pending.checked());
        assert!(!pending.can_change());
        let failed = pending.receiving(Request::Set(true), State::ChangeFailed(false));
        assert!(!failed.checked());
        assert!(failed.can_change());
        assert_eq!(failed.receiving(Request::Refresh, off), failed);
        assert_eq!(failed.receiving(Request::Refresh, on), on);
    }
}
