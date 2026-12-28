mod routes;

use super::{Editor, Target, request::Request};
use crate::{
    conversation::Bot,
    search::{Choice, Kind, Picked, SearchMenu},
};
use anyhow::{Context as _, Result, ensure};
use desktop_core::Client;
use gpui::{App, Context, Window, prelude::*};
pub(crate) use routes::{EditorHost, Route};
pub(super) use routes::{Identity, LiveRoutes};
use serde::Deserialize;
use std::{
    collections::{HashMap, HashSet},
    rc::Rc,
};

type OpenRemote = dyn Fn(&str, &str, &mut Window, &mut App);

#[derive(Clone, Default)]
pub struct BotEditorOptions {
    clients: HashMap<String, Client>,
    pub(super) preferred_model: Option<(String, String)>,
    pub(super) open_remote: Option<Rc<OpenRemote>>,
    pub(super) sandboxes: Option<std::sync::Arc<dyn super::BotSandboxes>>,
}

impl BotEditorOptions {
    pub fn with_machine(mut self, machine_id: impl Into<String>, client: Client) -> Self {
        self.clients.insert(machine_id.into(), client);
        self
    }

    pub fn with_preferred_model(
        mut self,
        harness: impl Into<String>,
        model: impl Into<String>,
    ) -> Self {
        self.preferred_model = Some((harness.into(), model.into()));
        self
    }

    pub fn on_remote_session(
        mut self,
        open: impl Fn(&str, &str, &mut Window, &mut App) + 'static,
    ) -> Self {
        self.open_remote = Some(Rc::new(open));
        self
    }
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Destination {
    pub id: String,
    pub name: String,
    pub icon: Option<String>,
    online: bool,
    is_current: bool,
    ephemeral: Option<serde_json::Value>,
    #[serde(skip)]
    label: Option<String>,
}

impl Destination {
    pub(super) fn label(&self) -> &str {
        self.label.as_deref().unwrap_or(&self.name)
    }
}

#[derive(Deserialize)]
struct Fleet {
    machines: Vec<Destination>,
}

impl Fleet {
    fn peers(mut self, fork: bool, connected: impl Fn(&str) -> bool) -> Vec<Destination> {
        let mut ids = HashSet::new();
        let mut ambiguous = HashSet::new();
        let mut names = HashMap::new();
        for machine in &self.machines {
            *names
                .entry(machine.name.trim().to_lowercase())
                .or_insert(0usize) += 1;
            if !ids.insert(machine.id.to_lowercase()) {
                ambiguous.insert(machine.id.to_lowercase());
            }
            if fork && machine.id.to_lowercase() != machine.name.to_lowercase() {
                ambiguous.insert(machine.name.to_lowercase());
            }
        }
        for machine in &mut self.machines {
            let name = machine.name.trim();
            if name.is_empty() || name.contains(char::is_control) {
                machine.label = Some(machine.id.clone());
            } else if names[&name.to_lowercase()] > 1 {
                machine.label = Some(format!("{name} ({})", machine.id));
            }
        }
        self.machines
            .into_iter()
            .filter(|m| {
                !m.is_current
                    && m.ephemeral.is_none()
                    && routes::valid_id(&m.id)
                    && (fork || connected(&m.id))
                    && !ambiguous.contains(&m.id.to_lowercase())
            })
            .collect()
    }

    fn check(self, id: &str, name: &str, fork: bool) -> Result<()> {
        ensure!(
            self.peers(fork, |_| true)
                .iter()
                .any(|m| m.id == id && m.name == name && m.online),
            "This machine is no longer available. Choose another machine."
        );
        Ok(())
    }
}

pub(super) enum Delivery {
    Current,
    CreateOn(Destination, Client),
    ForkTo(Destination, Option<Client>, Box<Bot>),
}

pub(super) enum Saved {
    Access(Box<(Route, desktop_projects::RepositoryAccess)>),
    Current(Bot),
    Remote {
        bot: Bot,
        machine: String,
        route: Option<Box<Route>>,
    },
}

impl Delivery {
    pub fn fork_machine(&self) -> Option<&str> {
        match self {
            Self::ForkTo(to, ..) => Some(&to.id),
            _ => None,
        }
    }

    fn client<'a>(&'a self, source: &'a Client) -> &'a Client {
        match self {
            Self::CreateOn(_, client) => client,
            _ => source,
        }
    }

    pub async fn send(self, request: Request, source: &Route) -> Result<Saved> {
        let route = match &self {
            Self::Current => {
                source.verified().await?;
                None
            }
            Self::CreateOn(to, client) => {
                let route = source.peer(to, client.clone())?;
                route.verified().await?;
                Some(route)
            }
            Self::ForkTo(to, peer, bot) => {
                if let Some(client) = peer.as_ref().filter(|_| !bot.projects.is_empty()) {
                    let route = source.peer(to, client.clone())?;
                    if let Some(access) = crate::projects::fork_access(source, bot, &route).await? {
                        return Ok(Saved::Access(Box::new((route, access))));
                    }
                } else {
                    crate::projects::verify_fork(source, bot).await?;
                }
                source.verify_fork(to, peer.as_ref()).await?
            }
        };
        let bot = request.send(self.client(source.client())).await?;
        match self {
            Self::Current => {
                bot.require_machine(source.id())?;
                Ok(Saved::Current(bot))
            }
            Self::CreateOn(to, _) | Self::ForkTo(to, ..) => {
                bot.require_machine(&to.id)?;
                Ok(Saved::Remote {
                    bot,
                    machine: to.label().to_owned(),
                    route: route.map(Box::new),
                })
            }
        }
    }
}

impl BotEditorOptions {
    pub(super) fn delivery(
        &self,
        target: &Target,
        destination: Option<&Destination>,
    ) -> Result<Delivery> {
        let Some(to) = destination else {
            return Ok(Delivery::Current);
        };
        ensure!(
            routes::valid_id(&to.id) && !to.is_current && to.ephemeral.is_none(),
            "Choose a different machine."
        );
        ensure!(to.online, "This machine is offline.");
        match target {
            Target::Fork(bot) => Ok(Delivery::ForkTo(
                to.clone(),
                self.clients.get(&to.id).cloned(),
                Box::new(bot.clone()),
            )),
            Target::Create => {
                let client = self
                    .clients
                    .get(&to.id)
                    .context("Connect to this machine first.")?;
                Ok(Delivery::CreateOn(to.clone(), client.clone()))
            }
            Target::Edit(_) => anyhow::bail!("An existing bot cannot change machines."),
        }
    }
}

impl Editor {
    pub(super) fn load_destinations(&mut self, cx: &mut Context<Self>) {
        let Some(home) = self.machine.clone() else {
            return;
        };
        if !self.config.clients.contains_key(home.id()) {
            return;
        }
        let fork = matches!(self.target, Target::Fork(_));
        if !fork && !self.config.clients.keys().any(|id| id != home.id()) {
            return;
        }
        self.fleet_error = None;
        self.fleet_loading = Some(desktop_ui::run(
            cx,
            async move { home.fleet().await },
            move |editor, result, cx| {
                editor.fleet_loading = None;
                match result {
                    Ok(fleet) => {
                        editor.destinations =
                            fleet.peers(fork, |id| editor.config.clients.contains_key(id));
                        if editor.target.edited().is_some() {
                            editor.load_peer_projects(cx);
                        }
                    }
                    Err(err) => editor.fleet_error = Some(err.to_string()),
                }
            },
        ));
        cx.notify();
    }

    pub(super) fn connected_peers(&self) -> Vec<Route> {
        let Some(home) = self.machine.as_ref() else {
            return Vec::new();
        };
        self.destinations
            .iter()
            .filter_map(|to| home.peer(to, self.config.clients.get(&to.id)?.clone()).ok())
            .collect()
    }

    pub(super) fn peer_client(&self) -> Option<&Client> {
        self.config.clients.get(&self.destination.as_ref()?.id)
    }

    pub(super) fn model_route(&self) -> Result<Route> {
        self.model_route_for(self.destination.as_ref())
    }

    fn model_route_for(&self, destination: Option<&Destination>) -> Result<Route> {
        let home = self
            .machine
            .as_ref()
            .context("Waiting for machine information.")?;
        if let Some(to) = destination {
            if let Some(peer) = self.config.clients.get(&to.id) {
                return home.peer(to, peer.clone());
            }
            ensure!(
                matches!(self.target, Target::Fork(_)),
                "Connect to this machine first."
            );
            home.check_unconnected(to)?;
        } else {
            home.check()?;
        }
        Ok(home.clone())
    }

    pub(super) fn load_models(&mut self, cx: &mut Context<Self>) {
        self.models = None;
        self.catalog = None;
        let route = match self.model_route() {
            Ok(route) => route,
            Err(err) => return self.fail(err),
        };
        let editing = self.target.edited().cloned();
        let selected = self
            .destination
            .as_ref()
            .map_or(route.id(), |m| m.id.as_str());
        let draft = self.drafts.get(selected).cloned().or_else(|| {
            if self.peer_client().is_some() {
                None
            } else {
                self.config.preferred_model.clone().map(Into::into)
            }
        });
        self.models = Some(desktop_ui::run(
            cx,
            async move {
                let catalog = crate::models::Catalog::load(&route, editing.as_ref(), draft).await?;
                route.check()?;
                Ok(catalog)
            },
            |editor, result, _| {
                editor.models = None;
                match result {
                    Ok(catalog) => editor.catalog = Some(catalog),
                    Err(err) => editor.fail(err),
                }
            },
        ));
    }

    pub(super) fn pick_machine(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(current) = &self.machine else { return };
        if self.operation.is_some()
            || self.machine_menu.is_some()
            || self.fleet_loading.is_some()
            || self.target.edited().is_some()
        {
            return;
        }
        let menu = cx.new(|cx| {
            SearchMenu::new(
                Kind::Machines,
                self.machine_choices(current),
                None,
                window,
                cx,
            )
        });
        cx.subscribe(&menu, |editor, menu, picked: &Picked, cx| {
            if editor.machine_menu.as_ref() != Some(&menu) {
                return;
            }
            editor.machine_menu = None;
            if let Some(id) = &picked.0 {
                if let Some(profile) = id.strip_prefix("sandbox:") {
                    editor.select_profile(profile, cx);
                } else {
                    editor.select_machine(id, cx);
                }
            }
            cx.notify();
        })
        .detach();
        self.machine_menu = Some(menu);
        self.load_profiles(cx);
        cx.notify();
    }

    pub(super) fn machine_choices(&self, current: &Route) -> Vec<Choice> {
        let selected = self
            .destination
            .as_ref()
            .map_or(current.id(), |m| m.id.as_str());
        let selected = if self.profiles.selected.is_some() {
            ""
        } else {
            selected
        };
        let mut choices = vec![Choice::machine(
            current.id(),
            current.name(),
            current.check().is_ok(),
            selected,
        )];
        choices.extend(self.destinations.iter().map(|m| {
            Choice::machine(
                &m.id,
                m.label(),
                self.model_route_for(Some(m)).is_ok(),
                selected,
            )
        }));
        choices.extend(self.profiles.choices());
        choices
    }

    fn select_machine(&mut self, id: &str, cx: &mut Context<Self>) {
        let Some(current) = &self.machine else { return };
        if self.operation.is_some() || self.target.edited().is_some() {
            return;
        }
        let destination = if id == current.id() {
            None
        } else if let Some(peer) = self.destinations.iter().find(|m| m.id == id && m.online) {
            Some(peer.clone())
        } else {
            return;
        };
        if self.profiles.selected.take().is_some() {
            self.error = None;
        }
        if self.destination.as_ref().map(|m| &m.id) != destination.as_ref().map(|m| &m.id) {
            if let Some(draft) = self
                .catalog
                .as_ref()
                .and_then(|catalog| catalog.selected()?.draft())
            {
                let previous = self
                    .destination
                    .as_ref()
                    .map_or(current.id(), |m| m.id.as_str());
                self.drafts.insert(previous.to_owned(), draft);
            }
            self.destination = destination;
            self.error = None;
            self.load_models(cx);
            self.profiles = Default::default();
            self.load_profiles(cx);
        }
    }
}

#[cfg(test)]
mod tests;
