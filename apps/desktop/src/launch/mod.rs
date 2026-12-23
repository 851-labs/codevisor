mod catalog;
mod draft;
mod files;
mod menus;
mod projects;
mod run_controls;
mod start;
mod target;
#[cfg(test)]
mod tests;
mod view;

use crate::{drafts::Drafts, profile::ServerState};
use catalog::{Catalog, Model};
use desktop_core::{Client, navigation::Pane};
use desktop_projects::ProjectPreferences;
use desktop_ui::run;
use draft::ActiveDraft;
pub use draft::LaunchDraft;
use gpui::{
    Context, Entity, EventEmitter, FocusHandle, Focusable, PathPromptOptions, Task, Window,
    prelude::*,
};
use gpui_component::input::{InputEvent, TextareaState};
use menus::Menu;
pub use start::Existing;
use start::{Chat, Identity, Start};
use std::path::PathBuf;
use target::{Control, Target};

pub enum LaunchEvent {
    Sent(Box<Pane>),
    Preferred((String, String)),
    Settings,
    ManageProjects(Option<String>),
}

pub struct Launcher {
    draft: ActiveDraft,
    staging: Option<Task<()>>,
    client: Client,
    focus: FocusHandle,
    editor: Entity<TextareaState>,
    model: Option<Model>,
    catalog: Catalog,
    loading: Option<Task<()>>,
    resolving: Option<Task<()>>,
    sending: Option<Task<()>>,
    error: Option<String>,
    menu: Option<Menu>,
    hovered: Option<Control>,
}

impl EventEmitter<LaunchEvent> for Launcher {}

impl Launcher {
    pub fn new(
        client: Client,
        machine: String,
        drafts: Drafts,
        state: &ServerState,
        existing: Option<Existing>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let (draft, text) = ActiveDraft::restore(
            machine,
            drafts,
            state,
            existing,
            cx.try_global::<ProjectPreferences>(),
        );
        let editor = cx.new(|cx| {
            TextareaState::new(window, cx)
                .auto_grow(1, 13)
                .submit_on_enter(true)
                .placeholder("Do something")
        });
        if !text.is_empty() {
            editor.update(cx, |input, cx| input.set_value(text, window, cx));
        }
        cx.subscribe_in(
            &editor,
            window,
            |this, _, event: &InputEvent, window, cx| match event {
                InputEvent::Change => {
                    this.save_draft(cx);
                    cx.notify();
                }
                InputEvent::PressEnter { shift: false, .. } => this.submit(window, cx),
                _ => {}
            },
        )
        .detach();
        let mut launcher = Self {
            client,
            focus: cx.focus_handle(),
            editor,
            draft,
            staging: None,
            model: None,
            catalog: Catalog::default(),
            loading: None,
            resolving: None,
            sending: None,
            error: None,
            menu: None,
            hovered: None,
        };
        launcher.observe_pickers(window, cx);
        launcher.reload(cx);
        launcher
    }

    fn save_draft(&self, cx: &Context<Self>) {
        self.draft.save(&self.editor.read(cx).value());
    }

    fn load_models(&mut self, cx: &mut Context<Self>) {
        let client = self.client.clone();
        let cwd = self.draft.target.cwd().map(str::to_owned);
        self.loading = Some(run(
            cx,
            async move { Catalog::load(&client, cwd).await },
            |this, result, _| {
                this.loading = None;
                match result {
                    Err(e) => this.error = Some(format!("{e:#}")),
                    Ok(catalog) => {
                        this.error = None;
                        this.catalog = catalog;
                        this.model = this
                            .catalog
                            .models()
                            .into_iter()
                            .find(|m| Some(&m.key()) == this.draft.preferred.as_ref());
                    }
                }
            },
        ));
        cx.notify();
    }

    pub fn focus(&self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(Menu::Add(_, picker)) = &self.menu {
            picker.focus_handle(cx).focus(window, cx);
        } else {
            self.editor.update(cx, |input, cx| input.focus(window, cx));
        }
    }

    pub fn insert(&self, text: String, window: &mut Window, cx: &mut Context<Self>) {
        self.editor
            .update(cx, |input, cx| input.insert(text, window, cx));
        self.focus(window, cx);
    }

    fn models_ready(&self) -> bool {
        self.loading.is_none() && !self.draft.target.pending()
    }

    fn can_submit(&self) -> bool {
        self.staging.is_none() && self.sending.is_none() && self.models_ready()
    }

    fn submit(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if !self.can_submit() || self.menu.is_some() {
            return;
        }
        let text = self.editor.read(cx).value().to_string();
        if text.trim().is_empty() && self.draft.files.is_empty() {
            return;
        }
        let Some(model) = self.model.as_ref() else {
            self.models(window, cx);
            return;
        };
        let request = Start {
            client: self.client.clone(),
            files: self.draft.files.clone(),
            attachment_directory: self.draft.store.attachments.clone(),
            machine: self.draft.machine.clone(),
            target: self.draft.target.clone(),
            chat: Chat {
                ids: self.draft.identity.clone(),
                harness: model.harness.clone(),
                settings: model.selections(&self.draft.parameters),
                text,
            },
        };
        self.resolving = None;
        self.error = None;
        self.sending = Some(desktop_ui::run_in(
            window,
            cx,
            request.send(),
            |this, result, window, cx| {
                this.sending = None;
                match result {
                    Ok(pane) => {
                        this.editor
                            .update(cx, |input, cx| input.set_value("", window, cx));
                        for file in this.draft.files.drain(..) {
                            file.discard(&this.draft.store.attachments);
                        }
                        this.draft.identity = Identity::default();
                        this.save_draft(cx);
                        cx.emit(LaunchEvent::Sent(Box::new(pane)));
                    }
                    Err(e) => {
                        this.error = Some(format!("{e:#}"));
                        this.focus(window, cx);
                    }
                }
            },
        ));
        cx.notify();
    }

    fn attach(&mut self, cx: &mut Context<Self>) {
        if self.sending.is_some() {
            return;
        }
        let paths = cx.prompt_for_paths(PathPromptOptions {
            files: true,
            directories: false,
            multiple: true,
            prompt: Some("Attach".into()),
        });
        cx.spawn(async move |weak, cx| {
            let Ok(Ok(Some(files))) = paths.await else {
                return;
            };
            let _ = weak.update(cx, |this, cx| this.add_files(files, cx));
        })
        .detach();
    }

    fn add_files(&mut self, mut paths: Vec<PathBuf>, cx: &mut Context<Self>) {
        if self.sending.is_some() || self.staging.is_some() || paths.is_empty() {
            return;
        }
        paths.dedup();
        if self.draft.files.len() + paths.len() > 10 {
            self.error = Some("Attach up to 10 files at once.".into());
            cx.notify();
            return;
        }
        self.error = None;
        self.staging = Some(run(
            cx,
            files::stage(self.draft.store.attachments.clone(), paths),
            |this, result, cx| {
                this.staging = None;
                match result {
                    Ok(files) => {
                        this.draft.files.extend(files);
                        this.save_draft(cx);
                    }
                    Err(error) => this.error = Some(error.to_string()),
                }
            },
        ));
        cx.notify();
    }
}
