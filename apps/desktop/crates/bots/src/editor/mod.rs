mod fields;
mod machines;
mod projects;
mod request;
mod review;
mod sandbox;
mod view;

pub use machines::BotEditorOptions;
use machines::{Delivery, Destination, Identity, LiveRoutes, Saved};
pub(crate) use machines::{EditorHost, Route};
use request::Request;
pub(crate) use request::Target;
pub use sandbox::{
    BotSandboxFuture, BotSandboxGuest, BotSandboxProfile, BotSandboxRequest, BotSandboxReservation,
    BotSandboxes,
};

use crate::{
    BotEvent,
    art::Artwork,
    mascot::{Mascot, Options, Picker},
    models::{Catalog, Draft, Pick},
    projects::Project,
    search::SearchMenu,
    sheet::{self, Sheet},
};
use anyhow::{Context as _, Result};
use desktop_core::Client;
use desktop_ui::run;
use gpui::{
    App, Context, DismissEvent, Entity, EventEmitter, FocusHandle, Focusable, Task, Window,
    prelude::*,
};
use gpui_component::{WindowExt, input::InputState, notification::Notification};
use std::{collections::HashMap, rc::Rc};
use uuid::Uuid;

pub(crate) struct Editor {
    client: Client,
    config: BotEditorOptions,
    routes: LiveRoutes,
    target: Target,
    id: Uuid,
    name: Entity<InputState>,
    avatar_focus: FocusHandle,
    move_agents: bool,
    machine: Option<Route>,
    destinations: Vec<Destination>,
    fleet_loading: Option<Task<()>>,
    fleet_error: Option<String>,
    destination: Option<Destination>,
    profiles: sandbox::Profiles,
    machine_menu: Option<Entity<SearchMenu>>,
    art: Artwork,
    options: Option<Rc<Options>>,
    mascot: Option<Mascot>,
    catalog: Option<Catalog>,
    drafts: HashMap<String, Draft>,
    projects: Option<Vec<Project>>,
    peers: Vec<projects::Peer>,
    operation: Option<Operation>,
    error: Option<String>,
    setup: Option<Task<()>>,
    models: Option<Task<()>>,
    project_list: Option<Task<()>>,
}

enum Operation {
    Saving,
    Sandbox(sandbox::Phase),
    Resolving { model: Option<String> },
    ChangingProject { id: String, adding: bool },
}

impl EventEmitter<BotEvent> for Editor {}
impl EventEmitter<DismissEvent> for Editor {}

impl Editor {
    pub fn open(
        client: Client,
        host: &EditorHost,
        target: Target,
        window: &mut Window,
        cx: &mut App,
    ) -> Entity<Self> {
        let (config, routes) = host.snapshot(&client);
        let editor = cx.new(|cx| {
            let mut editor = Self {
                name: sheet::input(&target.name(), "Bot name", window, cx),
                avatar_focus: cx.focus_handle(),
                art: Artwork::new(client.clone(), cx),
                client,
                config,
                routes,
                target,
                id: Uuid::new_v4(),
                move_agents: true,
                machine: None,
                destinations: vec![],
                fleet_loading: None,
                fleet_error: None,
                destination: None,
                profiles: Default::default(),
                machine_menu: None,
                options: None,
                mascot: None,
                catalog: None,
                drafts: HashMap::new(),
                projects: None,
                peers: Vec::new(),
                operation: None,
                error: None,
                setup: None,
                models: None,
                project_list: None,
            };
            cx.on_release(Self::release_sandbox).detach();
            editor.load(cx);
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
        if self.machine.is_none() {
            if self.setup.is_none() {
                self.load_identity(cx);
            }
            return;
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
        let routes = self.routes.clone();
        self.setup = Some(run(
            cx,
            async move {
                let (machine, options) = tokio::try_join!(
                    client.get::<Identity>("/v1/info"),
                    client.get::<Options>("/v1/bot-mascots"),
                )?;
                Ok((Route::home(client, machine, routes)?, options))
            },
            |editor, result, cx| {
                editor.setup = None;
                match result {
                    Ok((machine, options)) => {
                        if let Target::Edit(bot) | Target::Fork(bot) = &editor.target
                            && let Err(error) = bot.require_machine(machine.id())
                        {
                            editor.fail(error);
                            return;
                        }
                        editor.machine = Some(machine);
                        editor.mascot = Some(options.starting_look(editor.target.saved_look()));
                        editor.options = Some(Rc::new(options));
                        editor.load(cx);
                        editor.load_destinations(cx);
                        editor.load_profiles(cx);
                    }
                    Err(err) => editor.fail(err),
                }
            },
        ));
    }

    fn machine_name(&self) -> &str {
        if let Some(profile) = &self.profiles.selected {
            return &profile.name;
        }
        self.destination
            .as_ref()
            .map(Destination::label)
            .or_else(|| self.machine.as_ref().map(Route::name))
            .unwrap_or("No machine")
    }

    fn can_save(&self, cx: &App) -> bool {
        if self.sandbox_pending() {
            return true;
        }
        self.operation.is_none()
            && self.machine_menu.is_none()
            && self.profiles.can_save()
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
        let picker = cx.new(|cx| Picker::new(mascot.clone(), options.clone(), &self.art, cx));
        self.present_child(&picker, window, cx);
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
        let route = match self.model_route() {
            Ok(route) => route,
            Err(err) => {
                self.fail(err);
                cx.notify();
                return;
            }
        };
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
        self.operation = Some(Operation::Resolving {
            model: pending.model_name().map(str::to_owned),
        });
        run(
            cx,
            async move {
                let capability = pending.resolve(&route).await?;
                route.check()?;
                Ok(capability)
            },
            |editor, result, cx| {
                editor.operation = None;
                match result {
                    Ok(capability) => {
                        if let Some(catalog) = &mut editor.catalog {
                            catalog.accept(capability);
                        }
                        if editor.target.edited().is_some() {
                            cx.emit(BotEvent::Changed(editor.client.connection_id()));
                        }
                    }
                    Err(err) => editor.fail(err),
                }
            },
        )
        .detach();
    }

    fn submission(&self, cx: &App) -> Result<(Delivery, Request)> {
        self.model_route()?;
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

    fn saved(&mut self, result: Result<Saved>, window: &mut Window, cx: &mut Context<Self>) {
        self.operation = None;
        let saved = match result {
            Ok(saved) => saved,
            Err(error) => return self.fail(error),
        };
        match saved {
            Saved::Access(blocked) => {
                let (target, access) = *blocked;
                return self.review_access(target, access, window, cx);
            }
            Saved::Current(bot) => {
                cx.emit(BotEvent::Changed(self.client.connection_id()));
                if self.target.edited().is_none()
                    && self
                        .machine
                        .as_ref()
                        .is_some_and(|route| route.check().is_ok())
                {
                    cx.emit(BotEvent::OpenSession(bot.session_id));
                }
            }
            Saved::Remote {
                bot,
                machine,
                route,
            } => {
                if let Some(destination) = route.as_ref().filter(|r| r.check().is_ok()) {
                    cx.emit(BotEvent::Changed(destination.client().connection_id()));
                }
                if matches!(self.target, Target::Fork(_)) {
                    cx.emit(BotEvent::Changed(self.client.connection_id()));
                }
                let open = self.config.open_remote.clone();
                let verb = if matches!(self.target, Target::Fork(_)) {
                    "Forked"
                } else {
                    "Created"
                };
                window.defer(cx, move |window, cx| {
                    if let (Some(open), Some(route)) = (open, route)
                        && route.check().is_ok()
                    {
                        open(route.id(), &bot.session_id, window, cx);
                        return;
                    }
                    window.push_notification(
                        Notification::success(format!("{verb} {} on {machine}", bot.name)),
                        cx,
                    );
                });
            }
        }
        cx.emit(DismissEvent);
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
        } else if self.profiles.selected.is_some() {
            self.cancel_sandbox(cx);
        } else if self.operation.is_none() {
            cx.emit(DismissEvent);
        }
    }

    fn submit(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if !self.can_save(cx) {
            return;
        }
        if self.profiles.selected.is_some() {
            self.submit_sandbox(cx);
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
        let name = self.name.read(cx).value();
        if let Some(review) = review::Review::remote(&delivery, &name, self.move_agents) {
            let review = review.open(window, cx);
            let mut approved = Some((delivery, request));
            cx.subscribe_in(
                &review,
                window,
                move |editor, _, _: &review::Confirmed, window, cx| {
                    if let Some((delivery, request)) = approved.take() {
                        editor.save(delivery, request, window, cx);
                    }
                },
            )
            .detach();
        } else {
            self.save(delivery, request, window, cx);
        }
    }
}

impl Editor {
    fn save(
        &mut self,
        delivery: Delivery,
        request: Request,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(source) = self.machine.clone() else {
            return;
        };
        if !self.can_save(cx) || self.profiles.selected.is_some() {
            return;
        }
        self.error = None;
        self.operation = Some(Operation::Saving);
        desktop_ui::run_in(
            window,
            cx,
            async move { delivery.send(request, &source).await },
            Self::saved,
        )
        .detach();
        cx.notify();
    }
}
