use gpui::{Context, Entity, UniformListScrollHandle, Window};

use crate::{
    ChatPane,
    action::{Action, Delivery},
    config::Pick,
    model_picker::ModelPicker,
    navigation::{Cursor, Navigation},
    slash::{Availability, Command, Token},
    submission::PromptSource,
};

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Kind {
    Attach,
    Slash,
}

impl Kind {
    pub fn navigation(self) -> Navigation {
        match self {
            Self::Slash => Navigation::Inline,
            _ => Navigation::Menu,
        }
    }
}

#[derive(Clone, PartialEq, Eq)]
pub(crate) enum Selection {
    Slash(Command),
    Attach(bool),
    BotControls(bool),
}

pub(crate) struct Entry {
    pub title: String,
    pub description: String,
    pub source: String,
    pub action: Selection,
}

#[derive(Default)]
pub(crate) struct Menu {
    pub bot_controls: bool,
    pub kind: Option<Kind>,
    pub rows: Vec<Entry>,
    pub cursor: Cursor,
    pub scroll: UniformListScrollHandle,
    pub picker: Option<Entity<ModelPicker>>,
    token: Option<Token>,
}

impl Menu {
    pub fn visible(&self) -> bool {
        self.kind == Some(Kind::Attach) || !self.rows.is_empty()
    }

    pub fn close(&mut self) {
        self.kind = None;
        self.picker = None;
        self.cursor.reset();
        self.rows.clear();
    }
}

impl ChatPane {
    pub(crate) fn open(&mut self, kind: Kind, window: &mut Window, cx: &mut Context<Self>) {
        if self.api.client.is_runner() || self.busy.is_some() {
            return;
        }
        if self.menu.kind == Some(kind) {
            self.close_menu(window, cx);
            return;
        }
        self.menu.close();
        self.menu.kind = Some(kind);
        self.menu.scroll = UniformListScrollHandle::new();
        self.focus_editor(window, cx);
        self.update_matches(cx);
    }

    pub(crate) fn close_menu(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.menu.close();
        self.focus_editor(window, cx);
        cx.notify();
    }

    pub(crate) fn sync_slash(&mut self, cx: &mut Context<Self>) {
        if self.menu.picker.is_some() {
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
        let Some(kind) = self.menu.kind else {
            cx.notify();
            return;
        };
        match kind {
            Kind::Attach => {
                for (title, photos) in [("Photos", true), ("Files", false)] {
                    self.menu.rows.push(Entry {
                        title: title.into(),
                        description: String::new(),
                        source: String::new(),
                        action: Selection::Attach(photos),
                    });
                }
                if let Some(show) = self.bot_model_toggle() {
                    self.menu.rows.push(Entry {
                        title: if show {
                            "Show model controls"
                        } else {
                            "Hide model controls"
                        }
                        .into(),
                        description: String::new(),
                        source: String::new(),
                        action: Selection::BotControls(show),
                    });
                }
            }
            Kind::Slash => {
                if let Some(token) = &self.menu.token {
                    let availability = Availability {
                        has_agent: self.detail.as_ref().is_some_and(|d| d.has_agent()),
                        sent_first: !self.outbox.read(cx).entries.is_empty()
                            || self.detail.as_ref().is_some_and(|d| d.has_prompt()),
                        running: self.running(),
                        editing_queue: self.draft.queue_id().is_some(),
                    };
                    let previous = self.effort.get(&self.effort_key()).map(String::as_str);
                    let matches =
                        self.commands
                            .matches(token, &self.configuration, previous, availability);
                    self.menu.rows = matches
                        .into_iter()
                        .map(|item| Entry {
                            title: item.title,
                            description: item.description,
                            source: item.source.into(),
                            action: Selection::Slash(item.command),
                        })
                        .collect();
                }
            }
        }
        self.menu
            .cursor
            .reconcile(kind.navigation(), self.menu.rows.len(), false);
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
        let action = row.action.clone();
        let title = row.title.clone();
        self.close_menu(window, cx);
        match action {
            Selection::Attach(photos) => self.browse(photos, window, cx),
            Selection::BotControls(show) => {
                if self.bot_model_toggle() == Some(show) {
                    self.menu.bot_controls = show;
                    cx.notify();
                }
            }
            Selection::Slash(command) => {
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
            }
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
