mod display;
mod host;
mod registry;
#[cfg(test)]
mod tests;
mod view;

use crate::model::{Content, Turn};
use desktop_browser::PluginAppResource;
pub(crate) use host::PluginApps;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use std::{fmt, ops::Deref, sync::Arc};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PluginPlacement {
    Tab,
    Split,
    Floating,
}

#[derive(Clone, PartialEq, Eq)]
pub struct PluginTab {
    pub resource: PluginAppResource,
    pub pane: String,
    pub connection: desktop_core::ConnectionId,
    pub placement: PluginPlacement,
}

pub enum PluginAppRequest {
    Expand(PluginAppResource),
    Reveal(PluginTab),
}

impl PluginAppRequest {
    pub fn resource(&self) -> &PluginAppResource {
        match self {
            Self::Expand(resource) => resource,
            Self::Reveal(tab) => &tab.resource,
        }
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppAttribution {
    #[serde(default)]
    kind: String,
    view_id: Option<String>,
    #[serde(default)]
    plugin: String,
}

impl AppAttribution {
    pub fn from_app(app: &PluginAppResource) -> Self {
        Self {
            kind: "app".into(),
            view_id: Some(app.view_id.clone()),
            plugin: app.server_name.clone(),
        }
    }

    pub fn sender(&self) -> &str {
        let name = self.plugin.trim();
        if name.is_empty() || name.contains(char::is_control) {
            "App"
        } else {
            name
        }
    }
}

#[derive(Clone, Eq, PartialEq)]
pub(crate) struct PluginApp(Arc<PluginAppResource>);

impl Deref for PluginApp {
    type Target = PluginAppResource;

    fn deref(&self) -> &Self::Target {
        &self.0
    }
}

impl fmt::Debug for PluginApp {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_tuple("PluginApp").field(&self.view_id).finish()
    }
}

impl PluginApp {
    pub fn on_machine(&self, machine: &str) -> Self {
        if self.machine_id.is_some() {
            return self.clone();
        }
        let mut resource = self.0.as_ref().clone();
        resource.machine_id = Some(machine.into());
        Self(Arc::new(resource))
    }
}

impl Turn {
    pub fn plugin_apps(&self) -> impl Iterator<Item = &PluginApp> {
        let tools = self
            .blocks
            .values()
            .filter_map(|block| match &block.content {
                Content::Tool(tool) if block.parent.is_none() && !tool.apps.is_empty() => {
                    Some(tool.apps.iter())
                }
                _ => None,
            });
        self.item.apps.iter().chain(tools.flatten())
    }
}

pub(crate) fn apps<'de, D: Deserializer<'de>>(de: D) -> Result<Vec<PluginApp>, D::Error> {
    Ok(decode_apps(&Value::deserialize(de)?))
}

pub(crate) fn decode_apps(list: &Value) -> Vec<PluginApp> {
    crate::tool::array(list).iter().filter_map(decode).collect()
}

fn decode(value: &Value) -> Option<PluginApp> {
    let field = |key: &str| value[key].as_str().map(str::trim).filter(|s| !s.is_empty());
    let valid_id = |id: &str| !matches!(id, "." | "..") && !id.contains(char::is_control);
    let view_id = field("viewId")?;
    let server_id = field("serverId")?;
    let machine_id = field("machineId");
    let uri = field("resourceUri")?;
    if !valid_id(view_id)
        || !valid_id(server_id)
        || machine_id.is_some_and(|id| !valid_id(id))
        || value
            .get("machineId")
            .is_some_and(|id| !id.is_string() && !id.is_null())
        || !uri
            .strip_prefix("ui://")
            .is_some_and(|path| !path.trim().is_empty())
        || uri.contains(char::is_control)
    {
        return None;
    }
    Some(PluginApp(Arc::new(PluginAppResource {
        view_id: view_id.into(),
        machine_id: machine_id.map(str::to_owned),
        server_id: server_id.into(),
        server_name: field("serverName")
            .filter(|name| !name.contains(char::is_control))
            .unwrap_or(server_id)
            .into(),
        tool_name: field("toolName")
            .filter(|name| !name.contains(char::is_control))
            .unwrap_or_default()
            .into(),
        resource_uri: uri.into(),
    })))
}
