#[cfg(any(target_os = "linux", test))]
pub(crate) mod prompt;

use gpui::{App, Context, Global, PromptButton, PromptLevel, Window, prelude::*};

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Question {
    Quit,
    CloseWindow,
    StopChat,
    StopTab,
}

impl Question {
    fn message(self) -> &'static str {
        match self {
            Self::Quit => "Are you sure you want to quit?",
            Self::CloseWindow => "Close this window?",
            Self::StopChat => "Are you sure you want to close this chat?",
            Self::StopTab => "Are you sure you want to close this tab?",
        }
    }

    fn detail(self) -> Option<&'static str> {
        match self {
            Self::Quit => None,
            Self::CloseWindow => Some("Are you sure you want to close this window?"),
            Self::StopChat => Some("The agent is still working. Closing this chat will stop it."),
            Self::StopTab => {
                Some("Closing this tab will stop the agents still working in its chats.")
            }
        }
    }

    fn answers(self) -> Vec<PromptButton> {
        let primary = if self == Self::Quit { "Quit" } else { "Close" };
        let mut buttons = vec![PromptButton::ok(primary), PromptButton::cancel("Cancel")];
        if self != Self::CloseWindow {
            buttons.push(PromptButton::new(format!("{primary} and Don’t Ask Again")));
        }
        buttons
    }
}

#[derive(Default)]
pub(crate) struct Confirming(bool);
impl Global for Confirming {}

pub fn active(cx: &App) -> bool {
    cx.try_global::<Confirming>().is_some_and(|p| p.0)
}

pub fn ask<T: 'static>(
    question: Question,
    window: &mut Window,
    cx: &mut Context<T>,
    accept: impl FnOnce(&mut T, bool, &mut Window, &mut Context<T>) + 'static,
) {
    if active(cx) {
        return;
    }
    cx.set_global(Confirming(true));
    let response = window.prompt(
        PromptLevel::Warning,
        question.message(),
        question.detail(),
        &question.answers(),
        cx,
    );
    cx.spawn_in(window, async move |weak, cx| {
        let choice = response.await.ok();
        let _ = cx.update(|window, cx| {
            cx.set_global(Confirming(false));
            if matches!(choice, Some(0 | 2)) {
                let _ = weak.update(cx, |this, cx| accept(this, choice == Some(2), window, cx));
            }
        });
    })
    .detach();
}

pub fn confirm_quit(development: bool, has_connected: bool, preference: bool) -> bool {
    !development && has_connected && preference
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_development_runner_never_blocks_relaunch() {
        assert!(!confirm_quit(true, true, true));
        assert!(!confirm_quit(false, false, true));
        assert!(!confirm_quit(false, true, false));
        assert!(confirm_quit(false, true, true));
    }

    #[test]
    fn closing_the_window_cannot_suppress_future_quit_or_stop_warnings() {
        assert_eq!(Question::CloseWindow.answers().len(), 2);
        for question in [Question::CloseWindow, Question::Quit, Question::StopChat] {
            assert!(question.answers()[1].is_cancel());
        }
    }
}
