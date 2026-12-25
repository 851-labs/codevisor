use crate::ChatPane;
use desktop_browser::{PluginAppResource, PluginDisplayMode};
use desktop_core::Client;
use desktop_transcript::{AppAttribution, PluginAppRequest, PluginTab};
use gpui::{App, Context, Window};
use serde::Serialize;
use std::rc::Rc;
use uuid::Uuid;

pub(crate) type OpenApp = dyn Fn(PluginAppRequest, &mut Window, &mut App) -> bool;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AppPrompt {
    text: String,
    client_action_id: Uuid,
    attribution: AppAttribution,
}

impl ChatPane {
    pub fn on_plugin_app(
        mut self,
        open: impl Fn(PluginAppRequest, &mut Window, &mut App) -> bool + 'static,
    ) -> Self {
        self.open_plugin_app = Some(Rc::new(open));
        self
    }

    pub fn set_plugin_client_resolver(
        &mut self,
        resolve: impl Fn(&str, &App) -> Option<Client> + 'static,
        cx: &mut Context<Self>,
    ) {
        self.transcript
            .update(cx, |pane, cx| pane.set_plugin_client_resolver(resolve, cx));
    }

    pub fn set_plugin_tabs(
        &mut self,
        tabs: Vec<PluginTab>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let tabs = unambiguous(tabs);
        if self.plugin_tabs == tabs {
            return;
        }
        for old in std::mem::replace(&mut self.plugin_tabs, tabs) {
            if !self
                .plugin_tabs
                .iter()
                .any(|tab| tab.resource == old.resource)
            {
                self.set_plugin_display(&old.resource, PluginDisplayMode::Inline, window, cx);
            }
        }
        self.restore_plugin_tabs(window, cx);
    }

    pub(crate) fn restore_plugin_tabs(&self, window: &mut Window, cx: &mut Context<Self>) {
        for tab in &self.plugin_tabs {
            if !self.transcript.read(cx).bound_plugin_tab(tab) {
                self.transcript.update(cx, |pane, cx| {
                    pane.bind_plugin_tab(tab, window, cx);
                });
            }
        }
    }

    pub fn owns_plugin_pane(&self, resource: &PluginAppResource, id: &str, cx: &App) -> bool {
        self.plugin_tabs.iter().any(|tab| {
            tab.pane == id
                && &tab.resource == resource
                && self.transcript.read(cx).bound_plugin_tab(tab)
        })
    }

    pub fn set_plugin_display(
        &mut self,
        resource: &PluginAppResource,
        mode: PluginDisplayMode,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        self.transcript.update(cx, |pane, cx| {
            pane.set_plugin_display(resource, mode, window, cx)
        })
    }

    pub fn send_plugin_message(
        &mut self,
        resource: &PluginAppResource,
        text: String,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.transcript.read(cx).has_plugin_tab(resource) {
            self.post_plugin_message(resource, text, window, cx);
        }
    }

    pub(crate) fn post_plugin_message(
        &mut self,
        resource: &PluginAppResource,
        text: String,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.api.client.is_runner() || !self.can_compose(cx) {
            return;
        }
        let Some(prompt) = AppPrompt::new(resource, &text) else {
            return;
        };
        let api = self.api.clone();
        let task = desktop_ui::run_in(
            window,
            cx,
            async move { api.send_app(&prompt).await },
            |pane, result, window, cx| match result {
                Ok(()) => pane.changed(window, cx),
                Err(_) => pane.error = Some("Couldn’t send the app’s message to this chat.".into()),
            },
        );
        self.track_action(task, cx);
    }
}

fn unambiguous(mut tabs: Vec<PluginTab>) -> Vec<PluginTab> {
    if tabs.len() > 1 {
        let mut counts = std::collections::HashMap::new();
        for tab in &tabs {
            *counts.entry(tab.resource.view_id.clone()).or_insert(0usize) += 1;
        }
        tabs.retain(|tab| counts[&tab.resource.view_id] == 1);
    }
    tabs
}

impl AppPrompt {
    fn new(resource: &PluginAppResource, text: &str) -> Option<Self> {
        let text = text.trim();
        if text.is_empty()
            || text.len() > 32 * 1024
            || text
                .chars()
                .any(|c| c.is_control() && !matches!(c, '\n' | '\t' | '\r'))
        {
            return None;
        }
        Some(Self {
            text: text.into(),
            client_action_id: Uuid::new_v4(),
            attribution: AppAttribution::from_app(resource),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn app() -> PluginAppResource {
        serde_json::from_value(json!({
            "viewId":"card-1","machineId":"machine","serverId":"charts",
            "serverName":"Charts","toolName":"show","resourceUri":"ui://charts/view"
        }))
        .unwrap()
    }

    #[test]
    fn only_unique_view_ids_bind_an_app_to_a_pane() {
        let client = Client::new("http://127.0.0.1:2222", None).unwrap();
        let tab = |pane: &str| PluginTab {
            resource: app(),
            pane: pane.into(),
            placement: desktop_transcript::PluginPlacement::Tab,
            connection: client.connection_id(),
        };
        let mut other = tab("other");
        other.resource.view_id = "card-2".into();
        let unique = unambiguous(vec![tab("first"), other.clone(), tab("last")]);
        assert!(unique == vec![other]);
        assert!(unambiguous(vec![tab("first")]) == vec![tab("first")]);
    }

    #[test]
    fn an_app_sends_only_a_plain_prompt_and_its_source_without_composer_options() {
        let prompt = AppPrompt::new(&app(), "  /plan\nNext\tpage  ").unwrap();
        let mut body = serde_json::to_value(prompt).unwrap();
        let id = body
            .as_object_mut()
            .unwrap()
            .remove("clientActionId")
            .unwrap();
        assert!(Uuid::parse_str(id.as_str().unwrap()).is_ok());
        assert_eq!(
            body,
            json!({
                "text":"/plan\nNext\tpage",
                "attribution":{"kind":"app","viewId":"card-1","plugin":"Charts"}
            })
        );
    }

    #[test]
    fn invalid_app_messages_cannot_be_forwarded_by_a_tab() {
        for text in [" \t\n", "bad\0input", &"a".repeat(32 * 1024 + 1)] {
            assert!(AppPrompt::new(&app(), text).is_none());
        }
    }
}
