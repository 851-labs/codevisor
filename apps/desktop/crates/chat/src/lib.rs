mod action;
mod attachments;
mod composer;
mod config;
mod controls;
mod menu;
mod outbox;
mod panels;
mod picker;
mod question;
mod questions;
mod queue;
mod quotes;
mod session;
mod slash;
mod state;
mod submission;
mod upload;

use std::collections::HashMap;

use action::SessionApi;
use attachments::Chip;
use config::{Catalog, Configuration, Scope};
use desktop_core::Client;
use desktop_transcript::{TranscriptEvent, TranscriptPane};
use gpui::{AppContext, Context, Entity, EventEmitter, FocusHandle, Focusable, Task, Window};
use gpui_component::input::{InputEvent, InputState, TextareaState};
use menu::Menu;
use outbox::Outbox;
use session::{Detail, History};
use slash::{Commands, Skill};
use submission::{Busy, Edit};

pub use config::{Choice, Setting};
pub use upload::upload;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ChatEvent {
    OpenFile(String),
    Changed,
    OpenSession(String),
}

impl EventEmitter<ChatEvent> for ChatPane {}

pub struct ChatPane {
    api: SessionApi,
    session_id: String,
    transcript: Entity<TranscriptPane>,
    editor: Entity<TextareaState>,
    files: Vec<Entity<Chip>>,
    preview: Option<Entity<Chip>>,
    edit: Edit,
    history: History,
    recall_task: Option<Task<()>>,
    outbox: Entity<Outbox>,
    detail: Option<Detail>,
    is_bot: bool,
    refresh_task: Option<Task<()>>,
    reload: bool,
    scope: Option<Scope>,
    catalog: Catalog,
    capabilities: Option<Task<()>>,
    configuration: Configuration,
    effort: HashMap<(String, String), String>,
    commands: Commands,
    skills: Vec<Skill>,
    skills_task: Option<Task<()>>,
    menu: Menu,
    question: Option<question::Draft>,
    answer: Entity<TextareaState>,
    secret: Entity<InputState>,
    question_focus: FocusHandle,
    advance: Option<Task<()>>,
    busy: Option<Busy>,
    expanded: bool,
    confirming_clear: bool,
    error: Option<String>,
    load_error: Option<String>,
    capability_error: Option<String>,
    dismissed_model: Option<String>,
}

impl ChatPane {
    pub fn new(
        client: Client,
        session_id: String,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let transcript =
            cx.new(|cx| TranscriptPane::new(client.clone(), session_id.clone(), window, cx));
        cx.subscribe_in(
            &transcript,
            window,
            |this, _, event: &TranscriptEvent, window, cx| match event {
                TranscriptEvent::Quote(text) => this.insert(text.clone(), window, cx),
                TranscriptEvent::OpenFile(path) => cx.emit(ChatEvent::OpenFile(path.clone())),
                TranscriptEvent::RefreshSession => this.refresh(window, cx),
            },
        )
        .detach();

        let editor = cx.new(|cx| {
            TextareaState::new(window, cx)
                .auto_grow(1, 13)
                .submit_on_enter(true)
                .placeholder("Do something")
        });
        cx.subscribe_in(
            &editor,
            window,
            |this, _, event: &InputEvent, window, cx| match event {
                InputEvent::PressEnter {
                    secondary,
                    shift: false,
                } => this.submit(*secondary, window, cx),
                InputEvent::Change => {
                    this.recall_task = None;
                    this.sync_slash(cx);
                    cx.notify();
                }
                _ => {}
            },
        )
        .detach();
        cx.observe_in(&editor, window, |this, _, _, cx| this.sync_slash(cx))
            .detach();

        let answer = cx.new(|cx| {
            TextareaState::new(window, cx)
                .auto_grow(1, 6)
                .submit_on_enter(true)
                .placeholder("Type your answer")
        });
        let secret = cx.new(|cx| {
            InputState::new(window, cx)
                .masked(true)
                .placeholder("Type your answer")
        });
        cx.subscribe_in(&answer, window, |this, _, event: &InputEvent, w, cx| {
            this.answer_event(event, false, w, cx)
        })
        .detach();
        cx.subscribe_in(&secret, window, |this, _, event: &InputEvent, w, cx| {
            this.answer_event(event, true, w, cx)
        })
        .detach();

        let api = SessionApi::new(client, &session_id);
        let outbox = Outbox::attach(&api, window, cx);
        let mut pane = Self {
            api,
            session_id,
            transcript,
            editor,
            answer,
            secret,
            question_focus: cx.focus_handle(),
            menu: Menu::new(window, cx),
            files: Vec::new(),
            preview: None,
            edit: Edit::Compose,
            history: History::default(),
            recall_task: None,
            outbox,
            detail: None,
            is_bot: false,
            refresh_task: None,
            reload: false,
            scope: None,
            catalog: Catalog::default(),
            capabilities: None,
            configuration: Configuration::default(),
            effort: HashMap::new(),
            commands: Commands::default(),
            skills: Vec::new(),
            skills_task: None,
            question: None,
            advance: None,
            busy: None,
            expanded: false,
            confirming_clear: false,
            error: None,
            load_error: None,
            capability_error: None,
            dismissed_model: None,
        };
        pane.restore_draft(window, cx);
        pane.refresh(window, cx);
        pane
    }

    pub fn focus(&self, window: &mut Window, cx: &mut Context<Self>) {
        if self.question.is_some() {
            self.question_focus.focus(window, cx);
        } else {
            self.focus_editor(window, cx);
        }
    }

    pub fn find(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.transcript.update(cx, |view, cx| view.find(window, cx));
    }

    pub fn insert(&mut self, text: String, window: &mut Window, cx: &mut Context<Self>) {
        self.editor
            .update(cx, |editor, cx| quotes::insert(editor, text, window, cx));
        self.focus_editor(window, cx);
        self.sync_slash(cx);
        cx.notify();
    }

    fn focus_editor(&self, window: &mut Window, cx: &mut Context<Self>) {
        self.editor.focus_handle(cx).focus(window, cx);
    }

    fn changed(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        // A snapshot requested before the mutation can restore stale controls.
        self.refresh_task = None;
        self.reload = false;
        self.transcript.update(cx, |view, cx| view.refresh(cx));
        self.refresh(window, cx);
        cx.emit(ChatEvent::Changed);
    }
}

#[cfg(test)]
mod tests;
