mod action;
mod attachments;
pub use attachments::{
    is_photo,
    thumbnail::{attachment_strip, remove_attachment_button, staged_attachment_face},
};
mod bot;
pub mod composer;
mod config;
mod controls;
mod draft;
mod menu;
mod model_change;
pub mod model_picker;
mod navigation;
mod outbox;
mod panels;
mod picker;
mod plugin;
mod plugin_app;
mod preview;
mod question;
mod question_card;
mod question_keys;
mod questions;
mod queue;
mod quotes;
mod retention;
mod retry;
mod session;
mod setup;
mod sheet;
mod slash;
pub mod staging;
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

pub use bot::BotState;
pub use config::{Choice, Setting};
pub use controls::surface as composer_surface;
pub use desktop_transcript::OpenDocument;
pub use draft::ComposerDraft;
pub use model_picker::ManageHarnesses;
pub use outbox::{
    OutboxSnapshot, disconnect_outboxes, first_prompt_received, reset_outboxes, sync_bot_states,
};
pub use plugin::PluginCloudSignInRequested;
pub use preview::ChatPreview;
pub use retention::clear_retained_drafts;
pub use session::reopen_runner_chat;
pub use submission::validate_runner_message;
pub use upload::upload_staged;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ChatEvent {
    OpenFile(String),
    OpenDocument(OpenDocument),
    Changed,
    DraftChanged(ComposerDraft),
    OpenSession(String),
    ThreadChanged,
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
impl EventEmitter<desktop_transcript::OpenSubagent> for ChatPane {}
impl EventEmitter<desktop_transcript::OpenHarnessAccounts> for ChatPane {}
impl EventEmitter<desktop_transcript::OpenMarkdownLink> for ChatPane {}
impl EventEmitter<ManageHarnesses> for ChatPane {}

pub struct ChatPane {
    api: SessionApi,
    session_id: String,
    transcript: Entity<TranscriptPane>,
    child_agents: Option<gpui::AnyView>,
    plugin_tabs: Vec<desktop_browser::PluginAppResource>,
    open_plugin_app: Option<std::rc::Rc<plugin_app::OpenApp>>,
    previews: preview::Previews,
    editor: Entity<TextareaState>,
    files: Vec<Entity<Chip>>,
    file_store: Option<attachments::FileStore>,
    attachment_scroll: gpui::ScrollHandle,
    draft: draft::DraftState,
    retention: retention::Retention,
    history: History,
    recall_task: Option<Task<()>>,
    outbox: Entity<Outbox>,
    detail: Option<Detail>,
    bot: BotState,
    refresh_task: Option<Task<()>>,
    reload: Option<state::Refresh>,
    scope: Option<Scope>,
    catalog: Catalog,
    capabilities: Option<Task<()>>,
    configuration: Configuration,
    is_side_chat: bool,
    pending_model: Option<model_picker::Model>,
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
    pane_focus: FocusHandle,
    question_focus: FocusHandle,
    option_scroll: gpui::ScrollHandle,
    reveal_option: std::rc::Rc<std::cell::Cell<bool>>,
    advance: Option<Task<()>>,
    busy: Option<Busy>,
    retried: Option<String>,
    expanded: bool,
    confirming_clear: bool,
    error: Option<String>,
    load_error: Option<String>,
    capability_error: Option<String>,
    dismissed_model: Option<String>,
    fallback: panels::FallbackNotice,
}

impl ChatPane {
    pub fn can_edit_workspace(&self, cx: &gpui::App) -> bool {
        self.writable_session(cx) && !self.api.client.is_runner()
    }

    pub fn set_workspace_opener(
        &self,
        open: Box<desktop_transcript::OpenWorkspacePage>,
        cx: &mut Context<Self>,
    ) {
        self.transcript
            .update(cx, |pane, _| pane.set_workspace_opener(open));
    }

    pub fn set_side_chat(&mut self, side: bool, cx: &mut Context<Self>) {
        if self.is_side_chat != side {
            self.is_side_chat = side;
            self.configuration.is_side_chat = side;
            self.update_matches(cx);
        }
    }

    pub fn new(
        client: Client,
        session_id: String,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let question_focus = cx.focus_handle();
        let chat = cx.weak_entity();
        let app_host = cx.weak_entity();
        let sender = cx.weak_entity();
        let markup = cx.weak_entity();
        let add_image = cx.weak_entity();
        let connect = cx.listener(Self::connect_plugin);
        let transcript = cx.new(|cx| {
            let transcript =
                TranscriptPane::new_pending(client.clone(), session_id.clone(), window, cx)
                    .with_interactions(
                        question_focus.clone(),
                        move |request, w, cx| {
                            chat.update(cx, |pane, cx| pane.inline_question(request, w, cx))
                                .ok()
                                .flatten()
                        },
                        connect,
                    );
            if client.is_runner() {
                return transcript;
            }
            transcript
                .with_plugin_apps(
                    move |resource, window, cx| {
                        let Some(chat) = app_host.upgrade() else {
                            return false;
                        };
                        let open = chat.read(cx).open_plugin_app.clone();
                        open.is_some_and(|open| open(resource, window, cx))
                    },
                    move |resource, text, window, cx| {
                        let _ = sender.update(cx, |pane, cx| {
                            pane.post_plugin_message(resource, text, window, cx)
                        });
                    },
                )
                .with_add_image(move |file, window, cx| {
                    let _ = add_image
                        .update(cx, |this, cx| this.attach_from_transcript(file, window, cx));
                })
                .with_add_markup(move |name, image, window, cx| {
                    markup.update(cx, |this, cx| this.attach_markup(name, image, window, cx))?
                })
        });
        Self::wire_retry(&transcript, window, cx);
        cx.subscribe_in(&transcript, window, Self::session_progress)
            .detach();
        cx.subscribe_in(&transcript, window, Self::queue_update)
            .detach();
        cx.subscribe_in(&transcript, window, Self::session_summary)
            .detach();
        cx.subscribe(
            &transcript,
            |pane, _, action: &desktop_transcript::BotAction, cx| {
                pane.bot_action(action, cx);
            },
        )
        .detach();
        cx.subscribe(
            &transcript,
            |this, _, event: &desktop_transcript::OpenHarnessAccounts, cx| {
                if !this.api.client.is_runner()
                    && this.can_compose(cx)
                    && event.session_id == this.session_id
                    && event.connection_id == this.connection_id()
                {
                    cx.emit(event.clone());
                }
            },
        )
        .detach();
        cx.subscribe(
            &transcript,
            |_, _, agent: &desktop_transcript::OpenSubagent, cx| {
                cx.emit(agent.clone());
            },
        )
        .detach();
        cx.subscribe(
            &transcript,
            |_, _, link: &desktop_transcript::OpenMarkdownLink, cx| {
                cx.emit(link.clone());
            },
        )
        .detach();
        cx.subscribe(&transcript, |_, _, target: &OpenDocument, cx| {
            cx.emit(ChatEvent::OpenDocument(target.clone()));
        })
        .detach();
        cx.subscribe_in(
            &transcript,
            window,
            |this, _, _: &desktop_transcript::DismissLivePreview, window, cx| {
                this.dismiss_live_preview(cx);
                this.sync_previews(window, cx);
            },
        )
        .detach();
        cx.subscribe(&transcript, Self::model_fallback).detach();
        cx.observe_in(&transcript, window, |this, transcript, window, cx| {
            this.sync_thread(transcript.read(cx).has_open_bot_thread(), cx);
            this.confirm_messages(cx);
            if !this.api.client.is_runner() {
                this.sync_previews(window, cx);
                this.restore_plugin_tabs(window, cx);
                this.reconcile_plugin(window, cx);
            }
            this.sync_active_question(window, cx);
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
        cx.on_focus(&editor.focus_handle(cx), window, |this, _, cx| {
            if this.menu.picker.take().is_some() {
                cx.notify();
            }
        })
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
            plugin_tabs: Vec::new(),
            open_plugin_app: None,
            child_agents: None,
            previews: preview::Previews::default(),
            editor,
            answer,
            secret,
            pane_focus: cx.focus_handle(),
            question_focus,
            option_scroll: gpui::ScrollHandle::new(),
            reveal_option: Default::default(),
            menu: Menu::default(),
            files: Vec::new(),
            file_store: None,
            attachment_scroll: gpui::ScrollHandle::new(),
            draft: draft::DraftState::default(),
            history: History::default(),
            recall_task: None,
            outbox,
            detail: None,
            bot: BotState::Loading,
            refresh_task: None,
            reload: None,
            scope: None,
            catalog: Catalog::default(),
            capabilities: None,
            configuration: Configuration::default(),
            is_side_chat: false,
            pending_model: None,
            effort: HashMap::new(),
            commands: Commands::default(),
            skills: Vec::new(),
            skills_task: None,
            question: None,
            setup: None,
            plugin: None,
            advance: None,
            busy: None,
            retried: None,
            expanded: false,
            confirming_clear: false,
            error: None,
            load_error: None,
            capability_error: None,
            dismissed_model: None,
            fallback: Default::default(),
        };
        pane.retain_draft(window, cx);
        pane.sync_bot_state(window, cx);
        pane.sync_bot_outbox(cx);
        pane.refresh(window, cx);
        pane
    }

    pub fn has_open_bot_thread(&self, cx: &gpui::App) -> bool {
        self.transcript.read(cx).has_open_bot_thread()
    }

    pub fn close_bot_thread(&self, window: &mut Window, cx: &mut Context<Self>) -> bool {
        self.transcript
            .update(cx, |pane, cx| pane.close_bot_thread(window, cx))
    }

    pub fn focus(&self, window: &mut Window, cx: &mut Context<Self>) {
        if self
            .transcript
            .update(cx, |pane, cx| pane.focus_bot_thread(window, cx))
        {
            return;
        }
        if !self.can_compose(cx) {
            self.pane_focus.focus(window, cx);
            return;
        }
        if self.focus_plugin(window, cx) {
            return;
        }
        if let Some(picker) = &self.menu.picker {
            picker.focus_handle(cx).focus(window, cx);
        } else if self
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

    pub fn set_child_agents(&mut self, agents: Option<gpui::AnyView>, cx: &mut Context<Self>) {
        if self.child_agents.as_ref().map(|v| v.entity_id())
            != agents.as_ref().map(|v| v.entity_id())
        {
            self.child_agents = agents;
            cx.notify();
        }
    }

    pub fn connection_id(&self) -> desktop_core::ConnectionId {
        self.api.client.connection_id()
    }

    pub fn reveal_tool(&mut self, id: &str, window: &mut Window, cx: &mut Context<Self>) {
        self.close_bot_thread(window, cx);
        self.transcript
            .update(cx, |view, cx| view.reveal_tool(id, cx));
    }

    pub fn find_next(&mut self, forward: bool, window: &mut Window, cx: &mut Context<Self>) {
        self.transcript
            .update(cx, |view, cx| view.find_next(forward, window, cx));
    }

    pub fn insert(&mut self, text: String, window: &mut Window, cx: &mut Context<Self>) {
        if !self.writable_session(cx) || self.saving() || self.busy == Some(Busy::Answer) {
            return;
        }
        self.close_bot_thread(window, cx);
        self.editor
            .update(cx, |editor, cx| quotes::insert(editor, text, window, cx));
        self.focus_editor(window, cx);
        self.editor_changed(cx);
    }

    fn focus_editor(&self, window: &mut Window, cx: &mut Context<Self>) {
        if self.can_compose(cx) {
            self.editor.focus_handle(cx).focus(window, cx);
        }
    }

    fn changed(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.refresh_task = None;
        self.reload = None;
        self.transcript.update(cx, |view, cx| view.refresh(cx));
        self.refresh(window, cx);
        cx.emit(ChatEvent::Changed);
    }
}

#[cfg(test)]
mod question_tests;
#[cfg(test)]
mod tests;
