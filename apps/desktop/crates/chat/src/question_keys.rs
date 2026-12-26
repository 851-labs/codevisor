use crate::question::Draft;
use gpui::KeyDownEvent;

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Command<'a> {
    Highlight,
    Back,
    Forward,
    Toggle(usize),
    Advance,
    Escape,
    Edit,
    Composer(&'a str),
    Handled,
}

impl Draft {
    pub fn transcript_shortcuts(&self) -> bool {
        !self.request.questions.is_empty() && self.request.setup().is_none()
    }

    pub fn key<'a>(&mut self, event: &'a KeyDownEvent) -> Option<Command<'a>> {
        let key = &event.keystroke;
        let modifiers = key.modifiers;
        if !event.prefer_character_input
            && (modifiers.platform || modifiers.control || modifiers.alt)
        {
            return None;
        }
        let semantic = if modifiers.shift || event.prefer_character_input {
            ""
        } else {
            key.key.as_str()
        };
        let count = self.current().count();
        let command = match semantic {
            "up" => {
                self.highlight = self.highlight.saturating_sub(1);
                Command::Highlight
            }
            "down" => {
                self.highlight = (self.highlight + 1).min(count.saturating_sub(1));
                Command::Highlight
            }
            "escape" => Command::Escape,
            "right" => Command::Forward,
            "left" => Command::Back,
            "space" | "enter" if event.is_held => Command::Handled,
            "space" => Command::Toggle(self.highlight),
            "enter" => {
                if !self.current().multi_select {
                    self.choose(self.highlight, false);
                }
                Command::Advance
            }
            _ => {
                if !self.current().is_secret
                    && let [digit @ b'1'..=b'9'] = semantic.as_bytes()
                    && usize::from(digit - b'0') <= count
                {
                    return Some(if event.is_held {
                        Command::Handled
                    } else {
                        Command::Toggle(usize::from(digit - b'1'))
                    });
                }
                let text = key
                    .key_char
                    .as_deref()
                    .filter(|s| !s.is_empty() && !s.chars().any(char::is_control))?;
                if self.request.inline() && !self.current().is_secret {
                    Command::Composer(text)
                } else if self.type_answer(text) {
                    Command::Edit
                } else {
                    return None;
                }
            }
        };
        Some(command)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{Keystroke, Modifiers};
    use serde_json::{Value, json};

    fn draft(question: Value) -> Draft {
        Draft::new(
            serde_json::from_value(json!({"questionId":"key","questions":[question]})).unwrap(),
        )
    }

    fn key(text: &str) -> KeyDownEvent {
        KeyDownEvent {
            keystroke: Keystroke {
                key: text.into(),
                key_char: (text.chars().count() == 1).then(|| text.to_owned()),
                ..Default::default()
            },
            is_held: false,
            prefer_character_input: false,
        }
    }

    #[test]
    fn free_form_questions_require_explicit_other_before_answering() {
        let mut q = draft(json!({"id":"input","allowsOther":true,"options":[]}));
        for text in ["W", "h", "y", "2", "?"] {
            assert_eq!(q.key(&key(text)), Some(Command::Composer(text)));
            assert_eq!(q.answers(), None);
        }
        assert_eq!(q.key(&key("1")), Some(Command::Toggle(0)));
        q.choose(0, true);
        q.set_text("Blue".into());
        assert_eq!(q.answers().unwrap()["input"].answers, ["Blue"]);
        assert_eq!(q.key(&key("w")), Some(Command::Composer("w")));
        assert_eq!(q.text(), "Blue");
    }

    #[test]
    fn digits_are_literal_in_secret_answers_even_before_focus() {
        let mut q = draft(json!({"id":"input","allowsOther":true,"isSecret":true}));
        assert_eq!(q.key(&key("1")), Some(Command::Edit));
        assert_eq!(q.text(), "1");
        assert_eq!(q.key(&key("2")), Some(Command::Edit));
        assert_eq!(q.answers().unwrap()["input"].answers, ["12"]);
        let mut secret = draft(json!({"id":"token","isSecret":true,"options":[{"label":"Skip"}]}));
        assert_eq!(secret.key(&key("1")), None);
        assert_eq!(secret.key(&key("a")), None);
    }

    #[test]
    fn choice_shortcuts_leave_modifiers_and_literal_composer_input_alone() {
        let mut q = draft(json!({"id":"pick","options":[{"label":"Here"}],"allowsOther":true}));
        assert_eq!(q.key(&key("1")), Some(Command::Toggle(0)));
        assert_eq!(q.key(&key("2")), Some(Command::Toggle(1)));
        assert_eq!(q.key(&key("3")), Some(Command::Composer("3")));
        assert_eq!(q.key(&key("a")), Some(Command::Composer("a")));
        let mut modified = key("a");
        modified.keystroke.modifiers = Modifiers::control();
        assert_eq!(q.key(&modified), None);
        modified.prefer_character_input = true;
        modified.keystroke.key_char = Some("ä".into());
        assert_eq!(q.key(&modified), Some(Command::Composer("ä")));
        assert_eq!(q.answers(), None);
    }

    #[test]
    fn typing_after_leaving_other_keeps_the_answer_and_edits_the_chat() {
        for multi in [false, true] {
            let mut q = draft(json!({
                "id":"color","options":[{"label":"Green"}],"allowsOther":true,"multiSelect":multi
            }));
            q.choose(1, false);
            q.set_text("amber".into());
            assert_eq!(q.key(&key("escape")), Some(Command::Escape));
            assert_eq!(q.key(&key("n")), Some(Command::Composer("n")));
            assert_eq!(q.text(), "amber");
            assert_eq!(q.answers().unwrap()["color"].answers, ["amber"]);
            assert_eq!(q.key(&key("1")), Some(Command::Toggle(0)));
        }
    }

    #[test]
    fn moving_and_toggling_before_return_sends_only_the_marked_colors() {
        let mut q = draft(json!({"id":"colors","multiSelect":true,"allowsOther":true,
            "options":[{"label":"Red"},{"label":"Green"},{"label":"Blue"}]}));
        assert_eq!(q.key(&key("down")), Some(Command::Highlight));
        assert_eq!(q.key(&key("space")), Some(Command::Toggle(1)));
        q.choose(1, true);
        assert_eq!(q.key(&key("up")), Some(Command::Highlight));
        assert_eq!(q.key(&key("enter")), Some(Command::Advance));
        assert_eq!(q.answers().unwrap()["colors"].answers, ["Green"]);
    }

    #[test]
    fn leaving_a_secret_choice_never_redirects_the_next_character_into_chat() {
        let mut q = draft(json!({"id":"code","isSecret":true,"allowsOther":true,
            "options":[{"label":"Skip"}]}));
        q.choose(1, false);
        assert_eq!(q.key(&key("escape")), Some(Command::Escape));
        assert_eq!(q.key(&key("1")), Some(Command::Edit));
        assert_eq!(q.text(), "1");
        assert_eq!(q.key(&key("s")), Some(Command::Edit));
        assert_eq!(q.text(), "1s");
    }

    #[test]
    fn return_selects_the_clamped_highlight_only_for_single_choice() {
        for multi in [false, true] {
            let mut q = draft(
                json!({"id":"pick","options":[{"label":"A"},{"label":"B"}],"multiSelect":multi}),
            );
            q.choose(0, true);
            q.key(&key("up"));
            assert_eq!(q.highlight, 0);
            q.key(&key("down"));
            q.key(&key("down"));
            assert_eq!(q.key(&key("space")), Some(Command::Toggle(1)));
            assert_eq!(q.key(&key("enter")), Some(Command::Advance));
            assert_eq!(
                q.answers().unwrap()["pick"].answers,
                [if multi { "A" } else { "B" }]
            );
        }
    }

    #[test]
    fn plan_shortcuts_work_with_a_transcript_focus_but_setup_owns_its_own_keys() {
        let mut q = Draft::new(crate::question::Request::plan());
        assert!(q.transcript_shortcuts());
        assert_eq!(q.key(&key("2")), Some(Command::Toggle(1)));
        q.choose(1, true);
        assert!(q.feedback());
        q.request.approval = false;
        assert!(q.transcript_shortcuts());
        assert_eq!(q.key(&key("up")), Some(Command::Highlight));
        assert_eq!(q.highlight, 0);
        assert_eq!(q.key(&key("down")), Some(Command::Highlight));
        assert_eq!(q.key(&key("enter")), Some(Command::Advance));
        for presentation in ["computerUsePermissions", "browserExtensionWaiting"] {
            let setup = draft(json!({"id":"input","presentation":presentation,"allowsOther":true}));
            assert!(!setup.transcript_shortcuts());
        }
    }

    #[test]
    fn a_held_key_never_submits_or_toggles_an_approval() {
        let mut q = Draft::new(crate::question::Request::plan());
        for text in ["enter", "1", "space"] {
            let mut event = key(text);
            event.is_held = true;
            assert_eq!(q.key(&event), Some(Command::Handled));
        }
        assert_eq!(q.answers(), None);
    }
}
