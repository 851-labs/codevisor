use super::{Failure, Plugin, PluginDisplayMode, valid_id};
use crate::BrowserPane;
use desktop_core::{Client, navigation::Pane};
use gpui::{Context, Window};
use serde::{Deserialize, Serialize};

#[derive(Clone, Deserialize, Serialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PluginAppResource {
    pub view_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub machine_id: Option<String>,
    pub server_id: String,
    pub server_name: String,
    pub tool_name: String,
    pub resource_uri: String,
}

impl PluginAppResource {
    pub fn from_tab(pane: &Pane) -> Option<Self> {
        if pane.provider_id != "plugin-app"
            || pane.pane_type != "app"
            || pane.resource_kind.as_deref() != Some("app-view")
        {
            return None;
        }
        let resource: Self = serde_json::from_str(pane.metadata.as_deref()?).ok()?;
        (resource.valid() && resource.view_id == pane.resource_id.as_deref()?).then_some(resource)
    }

    fn valid(&self) -> bool {
        valid_id(&self.view_id)
            && valid_id(&self.server_id)
            && self.machine_id.as_deref().is_none_or(valid_id)
    }

    pub(super) fn plugin(&self, mode: PluginDisplayMode) -> Result<Plugin, Failure> {
        if !self.valid() {
            return Err(Failure::Missing);
        }
        Ok(Plugin::App {
            view: self.view_id.clone(),
            server: Some(self.server_id.clone()),
            mode,
            host: super::HostModes::Fixed,
        })
    }
}

impl BrowserPane {
    pub fn plugin_app(
        client: Client,
        resource: &PluginAppResource,
        mode: PluginDisplayMode,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        Self::host_plugin(
            client,
            resource.view_id.clone(),
            resource.plugin(mode),
            window,
            cx,
        )
    }
}
