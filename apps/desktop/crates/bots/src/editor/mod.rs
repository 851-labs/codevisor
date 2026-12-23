mod fields;
mod projects;
mod request;
mod view;

pub(crate) use request::Target;

use crate::{
    BotEvent,
    art::Artwork,
    conversation::Bot,
    mascot::{Mascot, Options, Picker},
    models::{Catalog, Pick},
    projects::Project,
    sheet::{self, Sheet},
};
use anyhow::Result;
use desktop_core::{Client, navigation::Machine};
use desktop_ui::run;
use gpui::{
    App, Context, DismissEvent, Entity, EventEmitter, FocusHandle, Focusable, Task, Window,
    prelude::*,
};
use gpui_component::{WindowExt, input::InputState, notification::Notification};
use serde::Deserialize;
use std::rc::Rc;
use uuid::Uuid;

pub(crate) struct Editor {
    client: Client,
    target: Target,
    id: Uuid,
    name: Entity<InputState>,
    move_agents: bool,
    machine: Option<Machine>,
    destinations: Vec<Destination>,
    destination: Option<Destination>,
    art: Artwork,
    options: Option<Rc<Options>>,
    mascot: Option<Mascot>,
    catalog: Option<Catalog>,
    projects: Option<Vec<Project>>,
    operation: Option<Operation>,
    error: Option<String>,
    setup: Option<Task<()>>,
    models: Option<Task<()>>,
    project_list: Option<Task<()>>,
}

enum Operation {
    Saving,
    Resolving,
    ChangingProject { id: String, adding: bool },
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Destination {
    id: String,
    name: String,
    online: bool,
    is_current: bool,
    ephemeral: Option<serde_json::Value>,
}

#[derive(Deserialize)]
struct Fleet {
    machines: Vec<Destination>,
}

impl EventEmitter<BotEvent> for Editor {}
impl EventEmitter<DismissEvent> for Editor {}

impl Editor {
    pub fn open(client: Client, target: Target, window: &mut Window, cx: &mut App) -> Entity<Self> {
        let editor = cx.new(|cx| {
            let mut editor = Self {
                name: sheet::input(&target.name(), "Bot name", window, cx),
                art: Artwork::new(client.clone(), cx),
                client,
                target,
                id: Uuid::new_v4(),
                move_agents: true,
                machine: None,
                destinations: vec![],
                destination: None,
                options: None,
                mascot: None,
                catalog: None,
                projects: None,
                operation: None,
                error: None,
                setup: None,
                models: None,
                project_list: None,
            };
            editor.load(cx);
            editor
        });
        sheet::present(&editor, window, cx);
        editor
    }

    fn load(&mut self, cx: &mut Context<Self>) {
        self.error = None;
        if self.machine.is_none() {
            self.load_identity(cx);
        }
        if self
            .catalog
            .as_ref()
            .is_none_or(|catalog| catalog.selected().is_none())
        {
            let client = self.client.clone();
            let editing = self.target.edited().cloned();
            self.models = Some(run(
                cx,
                async move { Catalog::load(&client, editing.as_ref()).await },
                |editor, result, _| {
                    editor.models = None;
                    match result {
                        Ok(catalog) => editor.catalog = Some(catalog),
                        Err(err) => editor.fail(err),
                    }
                },
            ));
        }
        if self.target.edited().is_some() && self.projects.is_none() {
            self.load_projects(cx);
        }
        cx.notify();
    }

    fn load_identity(&mut self, cx: &mut Context<Self>) {
        let client = self.client.clone();
        let forking = matches!(self.target, Target::Fork(_));
        self.setup = Some(run(
            cx,
            async move {
                let (machine, options) = tokio::try_join!(
                    client.get::<Machine>("/v1/info"),
                    client.get::<Options>("/v1/bot-mascots"),
                )?;
                Ok((machine, options))
            },
            |editor, result, _| {
                editor.setup = None;
                match result {
                    Ok((machine, options)) => {
                        editor.machine = Some(machine);
                        editor.mascot = Some(options.starting_look(editor.target.saved_look()));
                        editor.options = Some(Rc::new(options));
                    }
                    Err(err) => editor.fail(err),
                }
            },
        ));

        if forking {
            let client = self.client.clone();
            run(
                cx,
                async move { client.get::<Fleet>("/v1/machines").await },
                |editor, result, _| {
                    if let Ok(fleet) = result {
                        editor.destinations = fleet
                            .machines
                            .into_iter()
                            .filter(|machine| !machine.is_current && machine.ephemeral.is_none())
                            .collect();
                    }
                },
            )
            .detach();
        }
    }

    fn machine_name(&self) -> &str {
        self.destination
            .as_ref()
            .map(|to| to.name.as_str())
            .or_else(|| self.machine.as_ref().map(|m| m.name.as_str()))
            .unwrap_or("No machine")
    }

    fn can_save(&self, cx: &App) -> bool {
        self.operation.is_none()
            && self.mascot.is_some()
            && !self.name.read(cx).value().trim().is_empty()
            && (self.target.edited().is_some()
                || self.catalog.as_ref().and_then(Catalog::selected).is_some())
    }

    fn customize(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.operation.is_some() {
            return;
        }
        let (Some(mascot), Some(options)) = (&self.mascot, &self.options) else {
            return;
        };
        let picker = Picker::open(mascot.clone(), options.clone(), &self.art, window, cx);
        cx.subscribe(&picker, |editor, _, look: &Mascot, cx| {
            editor.mascot = Some(look.clone());
            cx.notify();
        })
        .detach();
    }

    fn choose(&mut self, pick: Pick, cx: &mut Context<Self>) {
        let Some(catalog) = self.catalog.clone() else {
            return;
        };
        if self.operation.is_some() {
            return;
        }
        let client = self.client.clone();
        let session = self.target.edited().map(|bot| bot.session_id.clone());
        self.operation = Some(Operation::Resolving);
        self.error = None;
        run(
            cx,
            async move { catalog.choose(pick, session, &client).await },
            |editor, result, cx| {
                editor.operation = None;
                match result {
                    Ok(catalog) => {
                        editor.catalog = Some(catalog);
                        if editor.target.edited().is_some() {
                            cx.emit(BotEvent::Changed);
                        }
                    }
                    Err(err) => editor.fail(err),
                }
            },
        )
        .detach();
        cx.notify();
    }

    fn saved(&mut self, result: Result<Bot>, window: &mut Window, cx: &mut Context<Self>) {
        self.operation = None;
        match result {
            Ok(bot) => {
                cx.emit(BotEvent::Changed);
                if let Some(to) = &self.destination {
                    window.push_notification(
                        Notification::success(format!("Forked {} on {}", bot.name, to.name)),
                        cx,
                    );
                } else if self.target.edited().is_none() {
                    cx.emit(BotEvent::OpenSession(bot.session_id));
                }
                cx.emit(DismissEvent);
            }
            Err(err) => self.fail(err),
        }
    }

    fn fail(&mut self, error: anyhow::Error) {
        self.error = Some(error.to_string());
    }
}

impl Sheet for Editor {
    fn focus(&self, cx: &App) -> Option<FocusHandle> {
        Some(self.name.read(cx).focus_handle(cx))
    }

    fn cancel(&mut self, _: &mut Window, cx: &mut Context<Self>) {
        if self.operation.is_none() {
            cx.emit(DismissEvent);
        }
    }

    fn submit(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if !self.can_save(cx) {
            return;
        }
        let Some(mascot) = &self.mascot else { return };
        let request = self.target.request(
            self.id,
            &self.name.read(cx).value(),
            mascot,
            self.catalog.as_ref().and_then(Catalog::selected),
            self.move_agents,
            self.destination
                .as_ref()
                .map(|destination| destination.id.as_str()),
        );
        let request = match request {
            Ok(request) => request,
            Err(err) => {
                self.fail(err);
                cx.notify();
                return;
            }
        };
        self.error = None;
        self.operation = Some(Operation::Saving);
        let client = self.client.clone();
        desktop_ui::run_in(
            window,
            cx,
            async move { request.send(&client).await },
            Self::saved,
        )
        .detach();
        cx.notify();
    }
}
