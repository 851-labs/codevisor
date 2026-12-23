use gpui::{AppContext, Context, Entity, UniformListScrollHandle, Window};
use gpui_component::input::{InputEvent, InputState};

use crate::{
    ChatPane,
    action::{Action, Delivery},
    config::{Pick, Setting},
    navigation::Cursor,
    slash::{Availability, Command, Token},
};

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Kind {
    Models,
    Parameters,
    Attach,
    Slash,
}

#[derive(Clone, PartialEq, Eq)]
pub(crate) enum Selection {
    Slash(Command),
    Pick(Pick),
    Attach(bool),
}

pub(crate) struct Entry {
    pub title: String,
    pub description: String,
    pub source: String,
    pub selected: bool,
    pub action: Selection,
}

pub(crate) struct Menu {
    pub kind: Option<Kind>,
    pub rows: Vec<Entry>,
    pub cursor: Cursor,
    pub scroll: UniformListScrollHandle,
    pub search: Entity<InputState>,
    token: Option<Token>,
}

impl Menu {
    pub fn new(window: &mut Window, cx: &mut Context<ChatPane>) -> Self {
        let search = cx.new(|cx| InputState::new(window, cx).placeholder("Search models"));
        cx.subscribe_in(
            &search,
            window,
            |this, _, event: &InputEvent, window, cx| match event {
                InputEvent::Change => {
                    this.menu.cursor.reset();
                    this.update_matches(cx);
                    this.menu
                        .scroll
                        .scroll_to_item(0, gpui::ScrollStrategy::Top);
                }
                InputEvent::PressEnter { .. } => {
                    this.accept_selected(window, cx);
                }
                _ => {}
            },
        )
        .detach();
        Self {
            kind: None,
            rows: Vec::new(),
            cursor: Cursor::default(),
            scroll: UniformListScrollHandle::new(),
            search,
            token: None,
        }
    }
    pub fn visible(&self) -> bool {
        matches!(
            self.kind,
            Some(Kind::Models | Kind::Parameters | Kind::Attach)
        ) || !self.rows.is_empty()
    }
    pub fn close(&mut self) {
        self.kind = None;
        self.cursor.reset();
        self.rows.clear();
    }

    fn setting(&mut self, setting: &Setting, group: &str, switch: Option<&str>, query: &str) {
        for value in &setting.options {
            let source = if value.group.is_empty() {
                group.to_string()
            } else {
                format!("{group} · {}", value.group)
            };
            if !query.is_empty()
                && ![&value.name, &value.value, &source]
                    .iter()
                    .any(|term| term.to_lowercase().contains(query))
            {
                continue;
            }
            let pick = match switch {
                Some(harness) => Pick::Switch {
                    harness: harness.into(),
                    id: setting.id.clone(),
                    value: value.value.clone(),
                },
                None => Pick::Config {
                    id: setting.id.clone(),
                    value: value.value.clone(),
                },
            };
            self.rows.push(Entry {
                title: value.name.clone(),
                description: String::new(),
                source,
                selected: switch.is_none() && setting.current_value == value.value,
                action: Selection::Pick(pick),
            });
        }
    }
}

impl ChatPane {
    pub(crate) fn open(&mut self, kind: Kind, window: &mut Window, cx: &mut Context<Self>) {
        if self.busy.is_some() {
            return;
        }
        if self.menu.kind == Some(kind) {
            self.close_menu(window, cx);
            return;
        }
        self.menu.kind = Some(kind);
        self.menu.cursor.reset();
        self.menu.scroll = UniformListScrollHandle::new();
        if matches!(kind, Kind::Models | Kind::Parameters) {
            self.menu.search.update(cx, |input, cx| {
                input.set_value("", window, cx);
                input.set_placeholder(
                    if kind == Kind::Models {
                        "Search models"
                    } else {
                        "Search model parameters"
                    },
                    window,
                    cx,
                );
                input.focus(window, cx);
            });
        } else {
            self.focus_editor(window, cx);
        }
        self.update_matches(cx);
    }

    pub(crate) fn close_menu(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.menu.close();
        self.focus_editor(window, cx);
        cx.notify();
    }

    pub(crate) fn sync_slash(&mut self, cx: &mut Context<Self>) {
        let editor = self.editor.read(cx);
        let token = if self.is_bot || editor.is_composing() {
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
        let highlighted = self
            .menu
            .cursor
            .index
            .and_then(|index| self.menu.rows.get(index))
            .filter(|row| matches!(row.action, Selection::Pick(_)))
            .map(|row| row.action.clone());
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
                        selected: false,
                        action: Selection::Attach(photos),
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
                            selected: false,
                            action: Selection::Slash(item.command),
                        })
                        .collect();
                }
            }
            Kind::Models => {
                let query = self.menu.search.read(cx).value().trim().to_lowercase();
                let active = self.harness().to_string();
                let current = self
                    .catalog
                    .harnesses
                    .iter()
                    .find(|c| c.harness.id == active);
                if let Some(setting) = self.configuration.model() {
                    self.menu.setting(
                        setting,
                        current.map_or(&active, |c| &c.harness.name),
                        None,
                        &query,
                    );
                }
                if self.detail.as_ref().is_some_and(|d| d.fresh())
                    && self.outbox.read(cx).entries.is_empty()
                {
                    for c in self
                        .catalog
                        .harnesses
                        .iter()
                        .filter(|c| c.harness.id != active)
                    {
                        if let Some(setting) = c.config_options.iter().find(|s| s.model()) {
                            self.menu.setting(
                                setting,
                                &c.harness.name,
                                Some(&c.harness.id),
                                &query,
                            );
                        }
                    }
                }
            }
            Kind::Parameters => {
                let query = self.menu.search.read(cx).value().trim().to_lowercase();
                for option in self.configuration.parameters() {
                    self.menu.setting(option, &option.name, None, &query);
                }
                if !self.is_bot {
                    if let Some(modes) = &self.configuration.modes {
                        for mode in &modes.available_modes {
                            if mode.name.to_lowercase().contains(&query)
                                || mode.id.to_lowercase().contains(&query)
                            {
                                self.menu.rows.push(Entry {
                                    title: mode.name.clone(),
                                    description: String::new(),
                                    source: "Mode".into(),
                                    selected: mode.id == modes.current_mode_id,
                                    action: Selection::Pick(Pick::Mode(mode.id.clone())),
                                });
                            }
                        }
                    } else if let Some(setting) =
                        self.configuration.options.iter().find(|s| s.mode())
                    {
                        self.menu.setting(setting, &setting.name, None, &query);
                    }
                }
            }
        }
        if let Some(highlighted) = highlighted {
            self.menu.cursor.index = self
                .menu
                .rows
                .iter()
                .position(|row| row.action == highlighted);
        }
        let searching = matches!(kind, Kind::Models | Kind::Parameters)
            && !self.menu.search.read(cx).value().trim().is_empty();
        self.menu
            .cursor
            .reconcile(kind, self.menu.rows.len(), searching);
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
        if self.busy.is_some() {
            return;
        }
        if self.loading_commands() {
            return;
        }
        let Some(row) = self.menu.rows.get(index) else {
            return;
        };
        let action = row.action.clone();
        let selected = row.selected;
        let title = row.title.clone();
        self.close_menu(window, cx);
        match action {
            Selection::Attach(photos) => self.browse(photos, window, cx),
            Selection::Pick(pick) => {
                if !selected {
                    self.pick(pick, window, cx);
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
                        self.enqueue("/compact".into(), Vec::new(), Delivery::Queue, cx)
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
