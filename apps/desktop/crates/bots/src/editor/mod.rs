mod fields;
mod machines;
mod projects;
mod request;
mod view;

pub use machines::BotEditorOptions;
use machines::{Delivery, Destination};
use request::Request;
pub(crate) use request::Target;

use crate::{
    BotEvent,
    art::Artwork,
    conversation::Bot,
    mascot::{Mascot, Options, Picker},
    models::{Catalog, Pick},
    projects::Project,
    search::SearchMenu,
    sheet::{self, Sheet},
};
use anyhow::{Context as _, Result};
use desktop_core::{Client, navigation::Machine};
use desktop_ui::run;
use gpui::{
    App, Context, DismissEvent, Entity, EventEmitter, FocusHandle, Focusable, Task, Window,
    prelude::*,
};
use gpui_component::{WindowExt, input::InputState, notification::Notification};
use std::rc::Rc;
use uuid::Uuid;

pub(crate) struct Editor {
    client: Client,
    config: BotEditorOptions,
    target: Target,
    id: Uuid,
    name: Entity<InputState>,
    avatar_focus: FocusHandle,
    move_agents: bool,
    machine: Option<Machine>,
    destinations: Vec<Destination>,
    destination: Option<Destination>,
    machine_menu: Option<Entity<SearchMenu>>,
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
    Resolving { model: Option<String> },
    ChangingProject { id: String, adding: bool },
}

impl EventEmitter<BotEvent> for Editor {}
impl EventEmitter<DismissEvent> for Editor {}

impl Editor {
    pub fn open(
        client: Client,
        config: BotEditorOptions,
        target: Target,
        window: &mut Window,
        cx: &mut App,
    ) -> Entity<Self> {
        let editor = cx.new(|cx| {
            let mut editor = Self {
                name: sheet::input(&target.name(), "Bot name", window, cx),
                avatar_focus: cx.focus_handle(),
                art: Artwork::new(client.clone(), cx),
                client,
                config,
                target,
                id: Uuid::new_v4(),
                move_agents: true,
                machine: None,
                destinations: vec![],
                destination: None,
                machine_menu: None,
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
            editor.load_destinations(cx);
            editor
        });
        sheet::present(&editor, window, cx);
        editor
    }

    fn load(&mut self, cx: &mut Context<Self>) {
        if self.operation.is_some() {
            return;
        }
        self.error = None;
        if self.machine.is_none() && self.setup.is_none() {
            self.load_identity(cx);
        }
        if self.models.is_none()
            && self
                .catalog
                .as_ref()
                .is_none_or(|catalog| catalog.selected().is_none())
        {
            self.load_models(cx);
        }
        if self.target.edited().is_some() && self.projects.is_none() && self.project_list.is_none()
        {
            self.load_projects(cx);
        }
        cx.notify();
    }

    fn load_identity(&mut self, cx: &mut Context<Self>) {
        let client = self.client.clone();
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
            && self.machine_menu.is_none()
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
        if self.operation.is_some() {
            return;
        }
        let Some(catalog) = &mut self.catalog else {
            return;
        };
        let session = self.target.edited().map(|bot| bot.session_id.clone());
        self.error = None;
        cx.notify();
        let pending = match catalog.choose(pick, session) {
            Ok(Some(pending)) => pending,
            Ok(None) => return,
            Err(err) => {
                self.fail(err);
                return;
            }
        };
        let client = self.peer_client().unwrap_or(&self.client).clone();
        self.operation = Some(Operation::Resolving {
            model: pending.model_name().map(str::to_owned),
        });
        run(
            cx,
            async move { pending.resolve(&client).await },
            |editor, result, cx| {
                editor.operation = None;
                match result {
                    Ok(capability) => {
                        if let Some(catalog) = &mut editor.catalog {
                            catalog.accept(capability);
                        }
                        if editor.target.edited().is_some() {
                            cx.emit(BotEvent::Changed);
                        }
                    }
                    Err(err) => editor.fail(err),
                }
            },
        )
        .detach();
    }

    fn submission(&self, cx: &App) -> Result<(Delivery, Request)> {
        let delivery = self
            .config
            .delivery(&self.target, self.destination.as_ref())?;
        let request = self.target.request(
            self.id,
            &self.name.read(cx).value(),
            self.mascot.as_ref().context("Choose a mascot")?,
            self.catalog.as_ref().and_then(Catalog::selected),
            self.move_agents,
            delivery.fork_machine(),
        )?;
        Ok((delivery, request))
    }

    fn saved(&mut self, result: Result<Bot>, window: &mut Window, cx: &mut Context<Self>) {
        self.operation = None;
        match result {
            Ok(bot) => {
                cx.emit(BotEvent::Changed);
                if let Some(to) = &self.destination {
                    if let Some(open) = self.config.open_remote.clone() {
                        let id = to.id.clone();
                        window.defer(cx, move |window, cx| open(&id, &bot.session_id, window, cx));
                    } else {
                        let verb = if matches!(self.target, Target::Fork(_)) {
                            "Forked"
                        } else {
                            "Created"
                        };
                        window.push_notification(
                            Notification::success(format!("{verb} {} on {}", bot.name, to.name)),
                            cx,
                        );
                    }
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
        if self.machine_menu.take().is_some() {
            cx.notify();
        } else if !matches!(self.operation, Some(Operation::Saving)) {
            cx.emit(DismissEvent);
        }
    }

    fn submit(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if !self.can_save(cx) {
            return;
        }
        let (delivery, request) = match self.submission(cx) {
            Ok(submission) => submission,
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
            async move { delivery.send(request, &client).await },
            Self::saved,
        )
        .detach();
        cx.notify();
    }
}
