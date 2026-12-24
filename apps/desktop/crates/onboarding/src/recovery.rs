use crate::view;
use desktop_core::profile_path::ProfilePathError;
use gpui::{
    App, Context, EventEmitter, FocusHandle, Focusable, KeyDownEvent, Keystroke, Modifiers, Render,
    Window, prelude::*,
};
use gpui_component::{
    Disableable, Sizable,
    button::{Button, ButtonVariants},
};
use std::{fs::TryLockError, io};

pub struct Recovery {
    focus: FocusHandle,
    focus_pending: bool,
    can_open_profile: bool,
    state: State,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RecoveryEvent {
    Retry,
    OpenProfile,
    Quit,
}

impl EventEmitter<RecoveryEvent> for Recovery {}

impl Recovery {
    pub fn new(error: &anyhow::Error, cx: &mut Context<Self>) -> Self {
        Self {
            focus: cx.focus_handle(),
            focus_pending: true,
            can_open_profile: true,
            state: State::failed(error),
        }
    }

    pub fn can_open_profile(mut self, available: bool) -> Self {
        self.can_open_profile = available;
        self
    }

    pub fn retry_failed(&mut self, error: &anyhow::Error, cx: &mut Context<Self>) {
        self.state = State::failed(error);
        self.focus_pending = true;
        cx.notify();
    }

    fn request(&mut self, event: RecoveryEvent, cx: &mut Context<Self>) {
        if event == RecoveryEvent::Retry {
            if !self.state.begin_retry() {
                return;
            }
            cx.notify();
        }
        cx.emit(event);
    }

    fn key(&mut self, event: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        let key = &event.keystroke;
        let focused = self.focus.is_focused(window);
        if let Some(action) = RecoveryEvent::shortcut(key, focused, Modifiers::secondary_key(cx)) {
            if !event.is_held {
                self.request(action, cx);
            }
        } else if key.key != "escape" || key.modifiers.modified() {
            return;
        }
        window.prevent_default();
        cx.stop_propagation();
    }
}

impl RecoveryEvent {
    fn shortcut(key: &Keystroke, focused: bool, primary: Modifiers) -> Option<Self> {
        match key.key.as_str() {
            "enter" if focused && !key.modifiers.modified() => Some(Self::Retry),
            "q" if key.modifiers == primary => Some(Self::Quit),
            _ => None,
        }
    }

    fn button(self, cx: &Context<Recovery>) -> Button {
        let (id, label) = match self {
            Self::Retry => ("retry", "Try Again"),
            Self::OpenProfile => ("open-profile", "Show Data Folder"),
            Self::Quit => ("quit", "Quit Codevisor"),
        };
        Button::new(id)
            .label(label)
            .on_click(cx.listener(move |pane, _, _, cx| pane.request(self, cx)))
    }
}

impl Focusable for Recovery {
    fn focus_handle(&self, _: &App) -> FocusHandle {
        self.focus.clone()
    }
}

impl Render for Recovery {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if std::mem::take(&mut self.focus_pending) {
            window.focus(&self.focus, cx);
        }
        let retrying = self.state == State::Retrying;
        let retry = RecoveryEvent::Retry
            .button(cx)
            .large()
            .primary()
            .disabled(retrying)
            .loading(retrying);
        let buttons = view::actions()
            .child(retry)
            .when(self.can_open_profile, |row| {
                row.child(RecoveryEvent::OpenProfile.button(cx).large())
            });
        let quit = RecoveryEvent::Quit.button(cx).link();
        let content = view::failure_panel(
            view::LOCAL_DATA_TITLE,
            self.state.message(),
            buttons,
            quit,
            cx,
        );
        view::frame(content, 0, false, window, cx)
            .id("profile-recovery")
            .track_focus(&self.focus)
            .tab_group()
            .on_key_down(cx.listener(Self::key))
    }
}

#[derive(Debug, PartialEq, Eq)]
enum State {
    Path(ProfilePathError),
    AlreadyOpen,
    Unreadable,
    AccessDenied,
    DiskFull,
    Unavailable,
    Retrying,
}

impl State {
    fn failed(error: &anyhow::Error) -> Self {
        if let Some(&cause) = error.downcast_ref::<ProfilePathError>() {
            return Self::Path(cause);
        }
        if matches!(
            error.downcast_ref::<TryLockError>(),
            Some(TryLockError::WouldBlock)
        ) {
            return Self::AlreadyOpen;
        }
        if error.is::<serde_json::Error>() {
            return Self::Unreadable;
        }
        match error.downcast_ref::<io::Error>().map(io::Error::kind) {
            Some(io::ErrorKind::PermissionDenied) => Self::AccessDenied,
            Some(io::ErrorKind::StorageFull) => Self::DiskFull,
            _ => Self::Unavailable,
        }
    }

    fn begin_retry(&mut self) -> bool {
        if *self == Self::Retrying {
            return false;
        }
        *self = Self::Retrying;
        true
    }

    fn message(&self) -> &'static str {
        match self {
            Self::Path(ProfilePathError::Invalid) => {
                "Restart Codevisor with an absolute path to a data folder below the root. Leave “..” out of the path."
            }
            Self::Path(ProfilePathError::NotDirectory) => {
                "A file or other item blocks the data folder path. Restart Codevisor with a different folder."
            }
            Self::Path(ProfilePathError::Redirected) => {
                "The data folder or a profile file is redirected. Use direct paths without symbolic links or junctions."
            }
            Self::Path(ProfilePathError::Nested) => {
                "This data folder is inside another Codevisor profile. Restart Codevisor with a folder outside that profile."
            }
            Self::Path(ProfilePathError::UnrelatedFiles) => {
                "This folder contains unrelated files. Leave them in place and restart Codevisor with an empty folder."
            }
            Self::Path(ProfilePathError::Unverified) => {
                "Codevisor couldn’t verify this profile. Check that you’re using the original data folder, then try again."
            }
            Self::AlreadyOpen => {
                "Another copy of Codevisor is using this profile. Close it, then try again."
            }
            Self::Unreadable => {
                "Codevisor couldn’t read this profile’s saved data. Check the data folder, then try again."
            }
            Self::AccessDenied => {
                "Codevisor can’t access the data folder. Check that you have access, then try again."
            }
            Self::DiskFull => {
                "There isn’t enough space to open this profile. Check the available disk space, then try again."
            }
            Self::Unavailable => view::LOCAL_DATA_HELP,
            Self::Retrying => "Opening your data…",
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use anyhow::Error;

    #[test]
    fn return_respects_button_focus_and_only_the_platform_quit_shortcut_quits() {
        for (primary, quit, other) in [
            (Modifiers::command(), "cmd-q", "ctrl-q"),
            (Modifiers::control(), "ctrl-q", "cmd-q"),
        ] {
            let action = |key: &'static str, focused| {
                RecoveryEvent::shortcut(&Keystroke::parse(key).unwrap(), focused, primary)
            };
            assert_eq!(action("enter", true), Some(RecoveryEvent::Retry));
            assert_eq!(action("enter", false), None);
            assert_eq!(action("ctrl-enter", true), None);
            assert_eq!(action("escape", true), None);
            assert_eq!(action("q", true), None);
            assert_eq!(action(other, true), None);
            assert_eq!(action(quit, false), Some(RecoveryEvent::Quit));
        }
    }

    #[test]
    fn profile_errors_select_guidance_without_exposing_the_cause_or_context() {
        let invalid = serde_json::from_str::<u64>(r#""private-value""#).unwrap_err();
        let denied = io::Error::new(io::ErrorKind::PermissionDenied, "private-path");
        for (cause, expected) in [
            (Error::new(invalid), State::Unreadable),
            (Error::new(denied), State::AccessDenied),
            (Error::msg("private-detail"), State::Unavailable),
        ] {
            let state = State::failed(&cause.context("private-context"));
            assert_eq!(state, expected);
            assert!(!state.message().contains("private-"));
        }
    }

    #[test]
    fn profile_path_guidance_uses_the_typed_cause_even_with_private_context() {
        for (cause, guidance) in [
            (ProfilePathError::Invalid, "absolute path"),
            (ProfilePathError::NotDirectory, "different folder"),
            (ProfilePathError::Redirected, "symbolic links"),
            (ProfilePathError::Nested, "outside that profile"),
            (ProfilePathError::UnrelatedFiles, "empty folder"),
            (ProfilePathError::Unverified, "original data folder"),
        ] {
            let error = Error::new(cause).context("private-path");
            let message = State::failed(&error).message();
            assert!(message.contains(guidance));
            assert!(!message.contains("private-path"));

            let same_text = Error::msg(cause.to_string());
            assert_eq!(State::failed(&same_text), State::Unavailable);
        }
    }

    #[test]
    fn a_pending_retry_rejects_repeat_requests_until_the_next_failure() {
        let locked = Error::new(TryLockError::WouldBlock).context("Opening profile");
        let mut state = State::failed(&locked);
        assert_eq!(state, State::AlreadyOpen);
        assert!(state.begin_retry());
        assert!(!state.begin_retry());

        let full = io::Error::from(io::ErrorKind::StorageFull);
        state = State::failed(&Error::new(full));
        assert_eq!(state, State::DiskFull);
        assert!(state.begin_retry());
    }
}
