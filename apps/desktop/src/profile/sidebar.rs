mod bots;
pub(crate) mod projects;
pub(crate) mod workspaces;
pub(crate) use bots::BotAccess;
use desktop_core::navigation::Machine;
use serde::{Deserialize, Deserializer, Serialize, de::DeserializeOwned};
use std::collections::BTreeMap;
use uuid::Uuid;

#[derive(Clone, Copy, Default, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) enum Mode {
    #[default]
    #[serde(rename = "code")]
    Code,
    #[serde(rename = "chat")]
    Bots,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Owner {
    pub server: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    instance: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    runner: Option<String>,
    pub(super) route: Route,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Route {
    Development,
    Packaged,
    Direct(String),
    Relay { account: String, device: String },
}

impl Owner {
    pub(crate) fn is_packaged(&self) -> bool {
        self.route == Route::Packaged
            && self.instance().is_some()
            && self.runner.is_none()
            && !self.server.is_empty()
    }

    pub fn new(machine: &Machine, route: Route) -> Self {
        Self {
            server: machine.id.clone(),
            instance: machine.machine_id.clone(),
            runner: None,
            route,
        }
    }

    pub fn for_connection(machine: &Machine, client: &desktop_core::Client, route: Route) -> Self {
        Self {
            runner: client.runner_sandbox_id().map(str::to_owned),
            ..Self::new(machine, route)
        }
    }

    pub fn device(&self) -> Option<&str> {
        if let Route::Relay { device, .. } = &self.route {
            Some(device)
        } else {
            None
        }
    }

    pub(crate) fn instance(&self) -> Option<&str> {
        self.instance.as_deref().filter(|id| !id.trim().is_empty())
    }

    pub(crate) fn runner_sandbox(&self) -> Option<&str> {
        self.runner.as_deref().filter(|id| !id.is_empty())
    }

    pub(crate) fn launch_installation(scope: &str, server: &str, instance: &str) -> Option<String> {
        let owner: Self = serde_json::from_str(scope).ok()?;
        (owner.runner.is_none()
            && owner.server == server
            && owner.instance() == Some(instance)
            && owner.pending_scope() == scope)
            .then(|| owner.installation_key())
    }

    pub fn direct_origin(&self) -> Option<&str> {
        if let Route::Direct(origin) = &self.route {
            Some(origin)
        } else {
            None
        }
    }

    pub fn draft_key(&self) -> String {
        match (&self.route, &self.runner) {
            (Route::Relay { account, .. }, Some(sandbox)) => {
                format!("\0runner\0{account}\0{sandbox}")
            }
            _ => self.server.clone(),
        }
    }

    pub fn state_key(&self) -> String {
        serde_json::to_string(self).expect("Serializing a machine identity with string fields")
    }

    pub fn installation_key(&self) -> String {
        let persistent = self
            .instance
            .as_ref()
            .is_some_and(|id| !id.trim().is_empty())
            || matches!((&self.route, &self.runner), (Route::Relay { account, device }, Some(sandbox))
                if !account.is_empty() && !device.is_empty() && !sandbox.is_empty() && self.server == *device);
        if persistent {
            format!("\0installation\0{}", self.state_key())
        } else {
            format!("\0connection\0{}", Uuid::new_v4())
        }
    }

    pub fn pending_scope(&self) -> String {
        if self.runner.is_some() {
            self.draft_key()
        } else {
            self.state_key()
        }
    }

    pub fn can_adopt_chats(&self, prefs: &super::Preferences) -> bool {
        if self.runner.is_some()
            || self
                .instance
                .as_deref()
                .is_none_or(|value| value.trim().is_empty())
        {
            return false;
        }
        let mut previous = prefs
            .servers
            .keys()
            .filter_map(|key| serde_json::from_str::<Owner>(key).ok())
            .filter(|owner| owner.runner.is_none() && owner.server == self.server);
        match previous.next() {
            Some(owner) => self == &owner && previous.next().is_none(),
            None => {
                matches!(self.route, Route::Development)
                    || self
                        .direct_origin()
                        .and_then(|origin| prefs.remembered.get(origin))
                        .is_some_and(|known| {
                            known.machine_id == self.server && known.instance_id == self.instance
                        })
            }
        }
    }

    pub fn adopt_legacy(&self, prefs: &mut super::Preferences) -> bool {
        let eligible = match &self.route {
            Route::Development => true,
            Route::Direct(origin) => prefs.remembered.get(origin).is_some_and(|saved| {
                saved.machine_id == self.server
                    && self.instance.is_some()
                    && saved.instance_id == self.instance
            }),
            Route::Relay { .. } | Route::Packaged => false,
        };
        if !eligible
            || prefs.servers.contains_key(&self.state_key())
            || prefs
                .sidebar
                .get(self.direct_origin())
                .is_some_and(|m| m.mode.is_some())
        {
            return false;
        }
        let Some(mut legacy) = prefs.servers.remove(&self.server) else {
            return false;
        };
        legacy.preference_edits = Default::default();
        prefs.servers.insert(self.state_key(), legacy);
        true
    }

    pub fn server_state(&self, prefs: &super::Preferences) -> super::ServerState {
        let mut state = prefs
            .servers
            .get(&self.state_key())
            .cloned()
            .unwrap_or_default();
        self.restore_panels(&mut state, prefs);
        state
    }

    pub fn restore_panels(&self, state: &mut super::ServerState, prefs: &super::Preferences) {
        if let Some(memory) = prefs.sidebar.get(self.direct_origin()) {
            state.sidebar = memory.docked_sidebar.unwrap_or(state.sidebar);
            state.inspector = memory.docked_inspector.unwrap_or(state.inspector);
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Chat {
    pub session: String,
    pub owner: Owner,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Workspace {
    pub id: String,
    pub project: String,
    pub archived: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chat: Option<Chat>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Code {
    pub owner: Owner,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workspace: Option<Workspace>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub launch: Option<Uuid>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Bot {
    pub owner: Owner,
    pub id: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub(crate) struct Memory {
    #[serde(
        deserialize_with = "preference",
        skip_serializing_if = "Option::is_none"
    )]
    pub docked_sidebar: Option<bool>,
    #[serde(
        deserialize_with = "preference",
        skip_serializing_if = "Option::is_none"
    )]
    pub docked_inspector: Option<bool>,
    #[serde(
        deserialize_with = "preference",
        skip_serializing_if = "Option::is_none"
    )]
    pub mode: Option<Mode>,
    #[serde(
        deserialize_with = "preference",
        skip_serializing_if = "Option::is_none"
    )]
    pub code: Option<Code>,
    #[serde(
        deserialize_with = "preference",
        skip_serializing_if = "Option::is_none"
    )]
    pub chat: Option<Bot>,
}

pub(super) fn preference<'de, D: Deserializer<'de>, T: DeserializeOwned + Default>(
    deserializer: D,
) -> Result<T, D::Error> {
    Ok(serde_json::from_value(serde_json::Value::deserialize(deserializer)?).unwrap_or_default())
}

impl Memory {
    pub fn remember(&mut self, mode: Mode, code: Option<Code>, chat: Option<Bot>) -> bool {
        let change = self.mode != Some(mode);
        self.mode = Some(mode);
        match mode {
            Mode::Bots if chat.is_some() && self.chat != chat => self.chat = chat,
            Mode::Code if code.is_some() && self.code != code => self.code = code,
            _ => return change,
        }
        true
    }
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub(crate) struct Selections {
    #[serde(default, deserialize_with = "preference")]
    pub bot_lists_v1: bots::BotLists,
    #[serde(
        default,
        deserialize_with = "preference",
        skip_serializing_if = "workspaces::Index::is_empty"
    )]
    pub workspace_search_v1: workspaces::Index,
    #[serde(deserialize_with = "preference")]
    fleet: Memory,
    #[serde(deserialize_with = "preference")]
    direct: BTreeMap<String, Memory>,
}

impl Selections {
    pub fn get(&self, direct: Option<&str>) -> Option<&Memory> {
        match direct {
            Some(server) => self.direct.get(server),
            None => Some(&self.fleet),
        }
    }

    pub fn forget_direct(&mut self, origin: &str) {
        self.direct.remove(origin);
        self.bot_lists_v1
            .remove(|owner| owner.direct_origin() == Some(origin));
    }

    pub fn signed_out(&mut self) {
        self.workspace_search_v1 = Default::default();
        self.bot_lists_v1.remove(|owner| owner.device().is_some());
        if let Some(workspace) = self
            .fleet
            .code
            .as_mut()
            .and_then(|code| code.workspace.as_mut())
        {
            workspace.chat.take_if(|chat| chat.owner.device().is_some());
        }
        self.fleet
            .code
            .take_if(|saved| saved.owner.device().is_some());
        self.fleet
            .chat
            .take_if(|saved| saved.owner.device().is_some());
    }

    pub fn edit(&mut self, direct: Option<&str>) -> &mut Memory {
        match direct {
            Some(server) => self.direct.entry(server.to_owned()).or_default(),
            None => &mut self.fleet,
        }
    }
}

#[cfg(test)]
mod tests;
