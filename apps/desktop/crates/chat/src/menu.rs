use gpui::{Context, Entity, UniformListScrollHandle, Window};

use crate::{
    ChatPane,
    action::{Action, Delivery},
    config::Pick,
    model_picker::ModelPicker,
    navigation::{Cursor, Navigation},
    slash::{Availability, Command, Item, Token},
    submission::PromptSource,
};

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Kind {
    Attach,
    Slash,
}

#[derive(Default)]
pub(crate) struct Menu {
    pub bot_controls: bool,
    pub kind: Option<Kind>,
    pub rows: Vec<Item>,
    pub cursor: Cursor,
    pub scroll: UniformListScrollHandle,
    pub picker: Option<Entity<ModelPicker>>,
    token: Option<Token>,
}

impl Menu {
    pub fn has_commands(&self) -> bool {
        self.kind == Some(Kind::Slash) && !self.rows.is_empty()
    }

    pub fn visible(&self) -> bool {
        self.kind == Some(Kind::Attach) || self.has_commands()
    }

    pub fn set_attach_open(&mut self, open: bool) {
        if open {
            self.close();
            self.kind = Some(Kind::Attach);
        } else if self.kind == Some(Kind::Attach) {
            self.close();
        }
    }

    pub fn close(&mut self) {
        self.kind = None;
        self.picker = None;
        self.cursor.reset();
        self.rows.clear();
    }
}

impl ChatPane {
    pub(crate) fn close_menu(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.menu.close();
        self.focus_editor(window, cx);
        cx.notify();
    }

    pub(crate) fn sync_slash(&mut self, cx: &mut Context<Self>) {
        if self.menu.picker.is_some() || self.menu.kind == Some(Kind::Attach) {
            return;
        }
        let editor = self.editor.read(cx);
        let token = if self.api.client.is_runner()
            || self.bot != crate::BotState::Ordinary
            || self.draft.queue_attribution().is_some()
            || editor.is_composing()
        {
            None
        } else {
            Token::parse(editor.text(), editor.selected_range(), editor.tokens())
        };
        if self.menu.token == token {
            return;
        }
        if self.menu.token.is_none() && token.is_some() {
            self.refresh_skills(cx);
        }
        self.menu.token = token;
        self.menu.kind = self.menu.token.as_ref().map(|_| Kind::Slash);
        self.menu.cursor.reset();
        self.menu.scroll = UniformListScrollHandle::new();
        self.update_matches(cx);
    }

    pub(crate) fn loading_commands(&self) -> bool {
        self.menu.kind == Some(Kind::Slash)
            && (self.capabilities.is_some()
                || self.detail.is_none()
                || (self.menu.rows.is_empty() && self.skills_task.is_some()))
    }

    pub(crate) fn update_matches(&mut self, cx: &mut Context<Self>) {
        self.menu.rows.clear();
        if self.menu.kind == Some(Kind::Slash)
            && let Some(token) = &self.menu.token
        {
            let availability = Availability {
                has_agent: self.detail.as_ref().is_some_and(|d| d.has_agent()),
                sent_first: !self.outbox.read(cx).entries.is_empty()
                    || self.detail.as_ref().is_some_and(|d| d.has_prompt()),
                running: self.running(),
                editing_queue: self.draft.queue_id().is_some(),
            };
            let previous = self.effort.get(&self.effort_key()).map(String::as_str);
            self.menu.rows =
                self.commands
                    .matches(token, &self.configuration, previous, availability);
        }
        self.menu
            .cursor
            .reconcile(Navigation::Inline, self.menu.rows.len(), false);
        cx.notify();
    }

    pub(crate) fn accept_selected(&mut self, window: &mut Window, cx: &mut Context<Self>) -> bool {
        let Some(index) = self.menu.cursor.index else {
            return false;
        };
        if self.loading_commands() {
            return true;
        }
        self.choose(index, window, cx);
        true
    }

    pub(crate) fn choose(&mut self, index: usize, window: &mut Window, cx: &mut Context<Self>) {
        if self.api.client.is_runner() || !self.can_compose(cx) || self.busy.is_some() {
            return;
        }
        if self.loading_commands() {
            return;
        }
        let Some(row) = self.menu.rows.get(index) else {
            return;
        };
        let command = row.command.clone();
        let title = row.title.clone();
        self.close_menu(window, cx);
        let Some(token) = self.menu.token.take() else {
            return;
        };
        let editor = self.editor.read(cx);
        if Token::parse(editor.text(), editor.selected_range(), editor.tokens()).as_ref()
            != Some(&token)
        {
            return;
        }
        let replacement = if command == Command::Insert {
            format!("{title} ")
        } else {
            String::new()
        };
        self.editor.update(cx, |editor, cx| {
            editor.set_selected_range(token.range, cx);
            editor.replace(replacement, window, cx);
        });
        self.editor_changed(cx);
        match command {
            Command::Insert => {}
            Command::Goal => {
                if self.draft.goal() {
                    self.cancel_edit(window, cx);
                } else if self.draft.queue_id().is_none() {
                    self.arm_goal(cx);
                    if let Some((true, pick)) = self.configuration.plan() {
                        self.execute(Action::Pick(pick), window, cx);
                    }
                }
            }
            Command::Compact => {
                self.enqueue(
                    "/compact".into(),
                    PromptSource::Command,
                    Delivery::Queue,
                    cx,
                );
            }
            Command::Fork => self.execute(Action::Fork, window, cx),
            Command::Configure(pick) => self.pick(pick, window, cx),
        }
        cx.notify();
    }

    pub(crate) fn pick(&mut self, pick: Pick, window: &mut Window, cx: &mut Context<Self>) {
        if self.draft.goal()
            && self
                .configuration
                .plan()
                .as_ref()
                .is_some_and(|(on, target)| !on && target == &pick)
        {
            self.cancel_edit(window, cx);
        }
        self.execute(Action::Pick(pick), window, cx);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::slash::{Commands, NativeSkills};
    use gpui_component::input::Rope;
    use serde_json::json;

    fn suggestions(query: &str) -> Menu {
        let skills: NativeSkills = serde_json::from_value(json!({
            "invocationPrefix": "$",
            "skills": [{"name": "review", "invocation": "$review"}]
        }))
        .unwrap();
        let token = Token::parse(&Rope::from(query), query.len()..query.len(), &[]).unwrap();
        let rows = Commands::merge(Some(&skills), &[]).matches(
            &token,
            &Default::default(),
            None,
            Availability::default(),
        );
        let mut menu = Menu {
            kind: Some(Kind::Slash),
            token: Some(token),
            rows,
            ..Menu::default()
        };
        menu.cursor
            .reconcile(Navigation::Inline, menu.rows.len(), false);
        menu
    }

    #[test]
    fn attachments_dismiss_inline_choices_without_reopening_the_same_token() {
        for query in ["/rev", "$rev"] {
            let mut menu = suggestions(query);
            let token = menu.token.clone();
            assert!(menu.has_commands());
            assert_eq!(menu.cursor.index, Some(0));
            menu.set_attach_open(true);
            assert!(menu.visible());
            assert!(!menu.has_commands());
            assert!(menu.rows.is_empty());
            assert_eq!(menu.cursor.index, None);
            menu.set_attach_open(false);
            assert!(!menu.visible());
            assert_eq!(menu.token, token);
        }
    }

    #[test]
    fn late_attachment_dismissal_preserves_new_suggestions() {
        let mut menu = suggestions("$rev");
        menu.set_attach_open(false);
        assert!(menu.has_commands());
        assert_eq!(menu.cursor.index, Some(0));
        assert_eq!(menu.rows[0].title, "$review");
        assert_eq!(menu.rows[0].command, Command::Insert);
    }
}
