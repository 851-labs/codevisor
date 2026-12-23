mod catalog;
mod menus;
mod start;
mod view;

use crate::{overlay::Overlay, profile::ServerState};
use catalog::{Catalog, Model};
use desktop_core::{Client, navigation::Pane};
use desktop_projects::Selection;
use desktop_ui::run;
use gpui::{Context, Entity, EventEmitter, PathPromptOptions, Task, Window, prelude::*};
use gpui_component::input::{InputEvent, TextareaState};
pub use start::Existing;
use start::{Identity, Start};
use std::{collections::BTreeMap, path::PathBuf};

pub enum LaunchEvent {
    Sent(Box<Pane>),
    Preferred((String, String)),
    Settings,
}

pub struct Launcher {
    client: Client,
    editor: Entity<TextareaState>,
    project: Option<Selection>,
    existing: Option<Existing>,
    model: Option<Model>,
    preferred: Option<(String, String)>,
    parameters: BTreeMap<String, String>,
    catalog: Catalog,
    loading: Option<Task<()>>,
    sending: Option<Task<()>>,
    identity: Identity,
    files: Vec<PathBuf>,
    error: Option<String>,
    overlay: Option<Overlay>,
}

impl EventEmitter<LaunchEvent> for Launcher {}

impl Launcher {
    pub fn new(
        client: Client,
        state: &ServerState,
        existing: Option<Existing>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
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
                InputEvent::Change => cx.notify(),
                InputEvent::PressEnter { shift: false, .. } => this.submit(window, cx),
                _ => {}
            },
        )
        .detach();
        let mut launcher = Self {
            client,
            editor,
            project: None,
            existing,
            model: None,
            preferred: state.preferred_model.clone(),
            parameters: BTreeMap::new(),
            catalog: Catalog::default(),
            loading: None,
            sending: None,
            identity: Identity::default(),
            files: Vec::new(),
            error: None,
            overlay: None,
        };
        launcher.reload(cx);
        launcher
    }

    pub fn reload(&mut self, cx: &mut Context<Self>) {
        let client = self.client.clone();
        self.loading = Some(run(
            cx,
            async move { Catalog::load(&client, None).await },
            |this, result, cx| {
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
                            .find(|m| Some(&m.key()) == this.preferred.as_ref());
                        if this.model.is_none() {
                            this.parameters.clear();
                        }
                    }
                }
                cx.notify();
            },
        ));
    }

    pub fn focus(&self, window: &mut Window, cx: &mut Context<Self>) {
        self.editor.update(cx, |input, cx| input.focus(window, cx));
    }

    pub fn insert(&self, text: String, window: &mut Window, cx: &mut Context<Self>) {
        self.editor
            .update(cx, |input, cx| input.insert(text, window, cx));
        self.focus(window, cx);
    }

    fn submit(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.sending.is_some() || self.overlay.is_some() {
            return;
        }
        let text = self.editor.read(cx).value().to_string();
        if text.trim().is_empty() && self.files.is_empty() {
            return;
        }
        let Some(model) = self.model.as_ref() else {
            self.models(window, cx);
            return;
        };
        let request = Start {
            client: self.client.clone(),
            ids: self.identity.clone(),
            files: self.files.clone(),
            project: self.project.clone(),
            existing: self.existing.clone(),
            harness: model.harness.clone(),
            settings: model.selections(&self.parameters),
            text,
        };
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
                        this.files.clear();
                        this.identity = Identity::default();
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

    fn add_files(&mut self, files: Vec<PathBuf>, cx: &mut Context<Self>) {
        if self.sending.is_some() {
            return;
        }
        for file in files {
            if !self.files.contains(&file) {
                self.files.push(file);
            }
        }
        cx.notify();
    }
}
