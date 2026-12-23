use super::{Editor, Target, request::Request};
use crate::{
    conversation::Bot,
    search::{Choice, Kind, Picked, SearchMenu},
};
use anyhow::{Context as _, Result, ensure};
use desktop_core::{Client, navigation::Machine};
use gpui::{App, Context, Window, prelude::*};
use gpui_kit_assets::IconName;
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
    online: bool,
    is_current: bool,
    ephemeral: Option<serde_json::Value>,
}

#[derive(Deserialize)]
struct Fleet {
    machines: Vec<Destination>,
}

impl Fleet {
    fn peers(self, fork: bool, connected: impl Fn(&str) -> bool) -> Vec<Destination> {
        let mut ids = HashSet::new();
        let mut ambiguous = HashSet::new();
        for machine in &self.machines {
            if !ids.insert(machine.id.to_lowercase()) {
                ambiguous.insert(machine.id.to_lowercase());
            }
            if fork && !machine.id.eq_ignore_ascii_case(&machine.name) {
                ambiguous.insert(machine.name.to_lowercase());
            }
        }
        self.machines
            .into_iter()
            .filter(|m| {
                !m.is_current
                    && m.ephemeral.is_none()
                    && !m.id.trim().is_empty()
                    && (fork || connected(&m.id))
                    && !ambiguous.contains(&m.id.to_lowercase())
            })
            .collect()
    }

    fn check(self, id: &str, fork: bool) -> Result<()> {
        ensure!(
            self.peers(fork, |_| true)
                .iter()
                .any(|m| m.id == id && m.online),
            "This machine is no longer available. Choose another machine."
        );
        Ok(())
    }
}

fn check_identity(expected: &str, actual: &str) -> Result<()> {
    ensure!(
        expected == actual,
        "The selected machine's connection has changed. Reconnect and try again."
    );
    Ok(())
}

async fn verify(client: &Client, id: &str) -> Result<()> {
    check_identity(id, &client.get::<Machine>("/v1/info").await?.id)
}

pub(super) enum Delivery {
    Current,
    CreateOn(String, Client),
    ForkTo(String),
}

impl Delivery {
    pub fn fork_machine(&self) -> Option<&str> {
        match self {
            Self::ForkTo(id) => Some(id),
            _ => None,
        }
    }

    fn client<'a>(&'a self, source: &'a Client) -> &'a Client {
        match self {
            Self::CreateOn(_, client) => client,
            _ => source,
        }
    }

    pub async fn send(self, request: Request, source: &Client) -> Result<Bot> {
        if let Self::CreateOn(id, _) | Self::ForkTo(id) = &self {
            let fleet = source.get::<Fleet>("/v1/machines").await?;
            fleet.check(id, matches!(self, Self::ForkTo(_)))?;
        }
        let client = self.client(source);
        if let Self::CreateOn(id, _) = &self {
            verify(client, id).await?;
        }
        request.send(client).await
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
            !to.is_current && to.ephemeral.is_none(),
            "Choose a different machine."
        );
        ensure!(to.online, "This machine is offline.");
        match target {
            Target::Fork(_) => Ok(Delivery::ForkTo(to.id.clone())),
            Target::Create => {
                let client = self
                    .clients
                    .get(&to.id)
                    .context("Connect to this machine first.")?;
                Ok(Delivery::CreateOn(to.id.clone(), client.clone()))
            }
            Target::Edit(_) => anyhow::bail!("An existing bot cannot change machines."),
        }
    }
}

impl Editor {
    pub(super) fn load_destinations(&self, cx: &mut Context<Self>) {
        let fork = matches!(self.target, Target::Fork(_));
        if !fork && (self.target.edited().is_some() || self.config.clients.is_empty()) {
            return;
        }
        let client = self.client.clone();
        desktop_ui::run(
            cx,
            async move { client.get::<Fleet>("/v1/machines").await },
            move |editor, result, _| {
                if let Ok(fleet) = result {
                    editor.destinations =
                        fleet.peers(fork, |id| editor.config.clients.contains_key(id));
                }
            },
        )
        .detach();
    }

    pub(super) fn peer_client(&self) -> Option<&Client> {
        self.config.clients.get(&self.destination.as_ref()?.id)
    }

    pub(super) fn load_models(&mut self, cx: &mut Context<Self>) {
        let editing = self.target.edited().cloned();
        let (client, expected, preferred) = match (&self.destination, self.peer_client()) {
            (Some(to), Some(peer)) => (peer.clone(), Some(to.id.clone()), None),
            _ => (
                self.client.clone(),
                None,
                self.config.preferred_model.clone(),
            ),
        };
        self.catalog = None;
        self.models = Some(desktop_ui::run(
            cx,
            async move {
                if let Some(id) = expected {
                    verify(&client, &id).await?;
                }
                crate::models::Catalog::load(&client, editing.as_ref(), preferred).await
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
        if self.operation.is_some() || self.machine_menu.is_some() || self.target.edited().is_some()
        {
            return;
        }
        let selected = self.destination.as_ref().map_or(&current.id, |m| &m.id);
        let choice = |id: &String, name: &String, enabled| Choice {
            id: id.clone(),
            name: name.clone(),
            icon: IconName::Monitor,
            mascot: None,
            enabled,
            checked: selected == id,
        };
        let mut choices = vec![choice(&current.id, &current.name, true)];
        choices.extend(
            self.destinations
                .iter()
                .filter(|m| m.id != current.id)
                .map(|m| choice(&m.id, &m.name, m.online)),
        );
        let menu = cx.new(|cx| SearchMenu::new(Kind::Machines, choices, None, window, cx));
        cx.subscribe(&menu, |editor, menu, picked: &Picked, cx| {
            if editor.machine_menu.as_ref() != Some(&menu) {
                return;
            }
            editor.machine_menu = None;
            if let Some(id) = &picked.0 {
                editor.select_machine(id, cx);
            }
            cx.notify();
        })
        .detach();
        self.machine_menu = Some(menu);
        cx.notify();
    }

    fn select_machine(&mut self, id: &str, cx: &mut Context<Self>) {
        let Some(current) = &self.machine else { return };
        if self.operation.is_some() || self.target.edited().is_some() {
            return;
        }
        let destination = if id == current.id {
            None
        } else if let Some(peer) = self.destinations.iter().find(|m| m.id == id && m.online) {
            Some(peer.clone())
        } else {
            return;
        };
        if self.destination.as_ref().map(|m| &m.id) != destination.as_ref().map(|m| &m.id) {
            self.destination = destination;
            self.error = None;
            self.load_models(cx);
        }
    }
}

#[cfg(test)]
mod tests;
