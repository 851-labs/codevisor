use gpui::PromptButton;

#[cfg(target_os = "linux")]
mod view;
#[cfg(target_os = "linux")]
pub(crate) use view::install;

#[derive(Debug, PartialEq, Eq)]
enum Action {
    Move(usize),
    Choose(usize),
}

fn cancel(buttons: &[PromptButton]) -> Option<usize> {
    buttons
        .iter()
        .position(PromptButton::is_cancel)
        .or_else(|| matches!(buttons, [PromptButton::Ok(_)]).then_some(0))
}

fn shortcut(buttons: &[PromptButton], current: usize, key: &str, shift: bool) -> Option<Action> {
    let count = buttons.len();
    if current >= count {
        return None;
    }
    match (key, shift) {
        ("escape", false) => cancel(buttons).map(Action::Choose),
        ("tab", false) | ("down" | "right", false) => Some(Action::Move((current + 1) % count)),
        ("tab", true) | ("up" | "left", false) => Some(Action::Move((current + count - 1) % count)),
        ("enter" | "space", false) => Some(Action::Choose(current)),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn focus_and_escape_resolve_to_cancel_in_either_button_order() {
        for buttons in [
            [
                PromptButton::cancel("Cancel"),
                PromptButton::new("Discard Draft"),
            ],
            [PromptButton::new("Allow"), PromptButton::cancel("Go Back")],
        ] {
            let default = cancel(&buttons).unwrap();
            assert!(buttons[default].is_cancel());
            for i in 0..buttons.len() {
                assert_eq!(
                    shortcut(&buttons, i, "escape", false),
                    Some(Action::Choose(default))
                );
            }
            assert_eq!(
                shortcut(&buttons, default, "enter", false),
                Some(Action::Choose(default))
            );
            assert_eq!(
                shortcut(&buttons, default, "tab", false),
                Some(Action::Move(1 - default))
            );
        }
    }

    #[test]
    fn cycling_focus_never_triggers_an_action() {
        let answers = super::super::Question::StopChat.answers();
        assert_eq!(shortcut(&answers, 0, "tab", true), Some(Action::Move(2)));
        assert_eq!(shortcut(&answers, 2, "right", false), Some(Action::Move(0)));
        assert_eq!(
            shortcut(&answers, 2, "enter", false),
            Some(Action::Choose(2))
        );
        assert_eq!(shortcut(&answers, 1, "space", true), None);
        assert_eq!(shortcut(&[], 0, "tab", false), None);
        assert_eq!(cancel(&[PromptButton::ok("OK")]), Some(0));
        assert_eq!(cancel(&[PromptButton::new("Allow")]), None);
    }
}
