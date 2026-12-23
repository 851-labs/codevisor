mod action;
mod attachments;
mod composer;
mod config;
mod controls;
mod draft;
mod menu;
mod navigation;
mod outbox;
mod panels;
mod picker;
mod plugin;
mod question;
mod question_card;
mod question_keys;
mod questions;
mod queue;
mod quotes;
mod retention;
mod session;
mod setup;
mod sheet;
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
use submission::Busy;

pub use config::{Choice, Setting};
pub use draft::ComposerDraft;
pub use retention::clear_retained_drafts;
pub use upload::upload;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ChatEvent {
    OpenFile(String),
    Changed,
    DraftChanged(ComposerDraft),
    OpenSession(String),
}

fn nullable<'de, D, T>(deserializer: D) -> Result<T, D::Error>
where
    D: serde::Deserializer<'de>,
    T: serde::Deserialize<'de> + Default,
{
    use serde::Deserialize;
    Ok(Option::<T>::deserialize(deserializer)?.unwrap_or_default())
}

impl EventEmitter<ChatEvent> for ChatPane {}

pub struct ChatPane {
    api: SessionApi,
    session_id: String,
    transcript: Entity<TranscriptPane>,
    editor: Entity<TextareaState>,
    files: Vec<Entity<Chip>>,
    preview: Option<Entity<Chip>>,
    draft: draft::DraftState,
    retention: retention::Retention,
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
    setup: Option<setup::Flow>,
    plugin: Option<Entity<plugin::Connect>>,
    answer: Entity<TextareaState>,
    secret: Entity<InputState>,
    question_focus: FocusHandle,
    option_scroll: gpui::ScrollHandle,
    reveal_option: std::rc::Rc<std::cell::Cell<bool>>,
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
        let question_focus = cx.focus_handle();
        let chat = cx.weak_entity();
        let connect = cx.listener(Self::connect_plugin);
        let transcript = cx.new(|cx| {
            TranscriptPane::new(client.clone(), session_id.clone(), window, cx).with_interactions(
                question_focus.clone(),
                move |request, w, cx| {
                    chat.update(cx, |pane, cx| pane.inline_question(request, w, cx))
                        .ok()
                        .flatten()
                },
                connect,
            )
        });
        cx.observe_in(&transcript, window, |this, transcript, window, cx| {
            this.reconcile_plugin(window, cx);
            let request = transcript.read(cx).pending_question();
            if request != this.question.as_ref().map(|draft| &draft.request) {
                this.sync_question(request.cloned(), window, cx);
            }
        })
        .detach();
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
                InputEvent::Change => this.editor_changed(cx),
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

        cx.on_focus(&question_focus, window, |this, _, cx| {
            this.reveal_option.set(true);
            cx.notify();
        })
        .detach();
        cx.on_blur(&question_focus, window, |this, _, cx| {
            this.advance = None;
            cx.notify();
        })
        .detach();

        let api = SessionApi::new(client, &session_id);
        let outbox = Outbox::attach(&api, window, cx);
        let mut pane = Self {
            retention: retention::Retention::new(&api, cx),
            api,
            session_id,
            transcript,
            editor,
            answer,
            secret,
            question_focus,
            option_scroll: gpui::ScrollHandle::new(),
            reveal_option: Default::default(),
            menu: Menu::new(window, cx),
            files: Vec::new(),
            preview: None,
            draft: draft::DraftState::default(),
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
            setup: None,
            plugin: None,
            advance: None,
            busy: None,
            expanded: false,
            confirming_clear: false,
            error: None,
            load_error: None,
            capability_error: None,
            dismissed_model: None,
        };
        pane.retain_draft(window, cx);
        pane.refresh(window, cx);
        pane
    }

    pub fn focus(&self, window: &mut Window, cx: &mut Context<Self>) {
        if self
            .question
            .as_ref()
            .is_some_and(|q| q.request.setup().is_none())
        {
            self.invalidate_question(true, cx);
            self.question_focus.focus(window, cx);
        } else {
            self.focus_editor(window, cx);
        }
    }

    pub fn find(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.transcript.update(cx, |view, cx| view.find(window, cx));
    }

    pub fn insert(&mut self, text: String, window: &mut Window, cx: &mut Context<Self>) {
        if self.saving() || self.busy == Some(Busy::Answer) {
            return;
        }
        self.editor
            .update(cx, |editor, cx| quotes::insert(editor, text, window, cx));
        self.focus_editor(window, cx);
        self.editor_changed(cx);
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
mod question_tests;
#[cfg(test)]
mod tests;
