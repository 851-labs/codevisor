use super::{
    Desk, Direction,
    commands::{Command, tab_actions},
    panes::Content,
    workspace::Tab,
};
use crate::{
    layout::LocalTab,
    picker::{Item, Pick, Picker},
};
use desktop_core::Client;
use desktop_ui::{column, run};
use gpui::{App, Context, Entity, EventEmitter, Render, Window, prelude::*, px};
use gpui_component::ActiveTheme;
use gpui_kit_assets::IconName;
use serde::Deserialize;
use std::collections::HashSet;

#[derive(Deserialize)]
struct Plugin {
    id: String,
    enabled: bool,
    capabilities: Option<Capabilities>,
}

#[derive(Deserialize)]
struct Capabilities {
    panes: Option<Vec<Offer>>,
}

#[derive(Deserialize)]
struct Offer {
    #[serde(rename = "type")]
    kind: String,
    title: String,
}

#[derive(Clone)]
enum Choice {
    BuiltIn(Command),
    Plugin(Box<Tab>),
}

fn offers(plugins: Vec<Plugin>) -> Vec<(String, Tab)> {
    let mut seen = HashSet::new();
    let mut items = Vec::new();
    for plugin in plugins {
        if !plugin.enabled || plugin.id.is_empty() {
            continue;
        }
        let Some(panes) = plugin.capabilities.and_then(|caps| caps.panes) else {
            continue;
        };
        for offer in panes {
            if !offer.kind.is_empty()
                && !offer.title.trim().is_empty()
                && seen.insert((plugin.id.clone(), offer.kind.clone()))
            {
                items.push((
                    offer.title.clone(),
                    Tab::plugin(&plugin.id, &offer.kind, &offer.title),
                ));
            }
        }
    }
    items
}

pub(super) struct Blank {
    picker: Entity<Picker>,
    choices: Vec<Choice>,
    loading: Option<gpui::Task<()>>,
}

impl EventEmitter<Choice> for Blank {}

impl Blank {
    fn new(
        client: Client,
        machine: &desktop_core::navigation::Machine,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let actions: Vec<_> = tab_actions(machine, client.is_remote(), client.is_runner())
            .copied()
            .collect();
        let items = actions
            .iter()
            .map(|(command, title, icon)| {
                let aliases = match command {
                    Command::SideChat => "new chat",
                    Command::Browser => "new browser",
                    Command::Terminal => "new terminal",
                    Command::File => "open file",
                    Command::Changes => "review changes diff",
                    #[cfg(feature = "screen")]
                    Command::Screen => "open desktop screen sharing",
                    _ => "",
                };
                Item::new(*title, "").icon(*icon).terms(aliases)
            })
            .collect();
        let labels = desktop_ui::choices::Labels {
            prompt: "Search",
            search: "Search new tab options",
            empty: "No results",
        };
        let picker = cx.new(|cx| Picker::new(items, labels, window, cx));
        cx.subscribe(&picker, |this, _, pick, cx| {
            if let Pick::Selected(index) = pick
                && let Some(choice) = this.choices.get(*index)
            {
                cx.emit(choice.clone());
            }
        })
        .detach();
        let choices = actions
            .iter()
            .map(|(command, _, _)| Choice::BuiltIn(*command))
            .collect();
        let mut view = Self {
            picker,
            choices,
            loading: None,
        };
        view.refresh_plugins(client, cx);
        view
    }

    pub(super) fn refresh_plugins(&mut self, client: Client, cx: &mut Context<Self>) {
        if client.is_runner() {
            return;
        }
        self.loading = Some(run(
            cx,
            async move { client.get::<Vec<Plugin>>("/v1/mcps").await },
            |this, result, cx| {
                this.loading = None;
                this.choices
                    .retain(|choice| matches!(choice, Choice::BuiltIn(_)));
                let builtins = this.choices.len();
                let mut items = Vec::new();
                for (title, tab) in offers(result.unwrap_or_default()) {
                    items.push(Item::new(title, "").icon(IconName::Puzzle));
                    this.choices.push(Choice::Plugin(Box::new(tab)));
                }
                this.picker
                    .update(cx, |picker, cx| picker.replace_after(builtins, items, cx));
                cx.notify();
            },
        ));
    }

    pub(super) fn focus(&self, window: &mut Window, cx: &mut App) {
        self.picker
            .update(cx, |picker, cx| picker.focus(window, cx));
    }
}

impl Render for Blank {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        column()
            .size_full()
            .items_center()
            .justify_center()
            .p(px(20.))
            .child(
                column()
                    .w_full()
                    .max_w(px(220.))
                    .h(px(42. + self.choices.len().min(9) as f32 * 24.))
                    .max_h_full()
                    .rounded(px(18.))
                    .bg(cx.theme().background)
                    .border_1()
                    .border_color(cx.theme().border)
                    .shadow_md()
                    .child(self.picker.clone()),
            )
    }
}

impl Desk {
    pub(super) fn blank_view(
        &self,
        id: String,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Content {
        let view = cx.new(|cx| Blank::new(self.client.clone(), &self.machine, window, cx));
        cx.subscribe_in(
            &view,
            window,
            move |this, _, choice: &Choice, window, cx| {
                if this
                    .current()
                    .is_none_or(|pane| pane.id != id || !LocalTab::is_blank(pane))
                {
                    return;
                }
                match choice {
                    Choice::BuiltIn(command) => this.tab(*command, window, cx),
                    Choice::Plugin(tab) if !this.client.is_runner() => {
                        this.create((**tab).clone(), None, window, cx)
                    }
                    Choice::Plugin(_) => {}
                }
            },
        )
        .detach();
        Content::Blank(view)
    }

    pub(super) fn new_tab(
        &mut self,
        direction: Option<Direction>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(ws) = self.state.selected.clone() else {
            self.navigate(None, w, cx);
            return;
        };
        if !self.client.is_runner()
            && direction.is_none()
            && self.current().is_some_and(|p| p.pane_type == "browser")
        {
            self.create(Tab::browser(None), None, w, cx);
            return;
        }
        let split = direction.and_then(|d| Some((self.current()?.id.clone(), d)));
        let Some(layout) = self.state.layouts.get_mut(&ws) else {
            return;
        };
        let tab = LocalTab::new(&ws);
        let split = split
            .as_ref()
            .map(|(id, direction)| (id.as_str(), *direction));
        if let Err(reason) = layout.add_local(&tab, split, true) {
            self.notice = Some(reason.into());
            return;
        }
        self.state.local_tabs.push(tab);
        self.reconcile(w, cx);
        self.show(true, w, cx);
        self.save(cx);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn runner_blank_tabs_offer_machine_tools_even_on_a_display_capable_linux_host() {
        use Command::*;
        let machine = serde_json::from_value(json!({
            "id":"host","name":"Linux","version":"1","platform":"linux",
            "features":["canonical-chat-v1","screen-sharing-v1","simulator-v1"]
        }))
        .unwrap();
        let choices = |runner| {
            tab_actions(&machine, true, runner)
                .map(|(action, _, _)| *action)
                .collect::<Vec<_>>()
        };
        assert_eq!(choices(true), [Terminal, File, Changes]);
        let server = choices(false);
        assert!(server.contains(&SideChat));
        assert!(server.contains(&Browser));
        #[cfg(feature = "screen")]
        assert!(server.contains(&Screen) && server.contains(&Simulator));
    }

    #[test]
    fn tab_offers_require_enabled_plugins_and_unique_pane_types() {
        let plugins = serde_json::from_value(json!([
            {"id":"off","enabled":false,"capabilities":{"panes":[{"type":"view","title":"Off"}]}},
            {"id":"empty","enabled":true},
            {"id":"first","enabled":true,"capabilities":{"panes":[
                {"type":"view","title":"First"},{"type":"view","title":"Duplicate"}]}},
            {"id":"second","enabled":true,"capabilities":{"panes":[{"type":"view","title":"Second"}]}}
        ])).unwrap();
        let mut tabs = offers(plugins);
        assert_eq!(tabs.len(), 2);
        assert_eq!(
            tabs.remove(0).1.body(),
            json!({"providerId":"plugin:first","paneType":"view","title":"First"})
        );
    }
}
