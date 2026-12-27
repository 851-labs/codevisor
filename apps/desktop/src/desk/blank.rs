#[cfg(all(test, feature = "ui-frames"))]
mod interaction;
mod opening;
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
use desktop_inspector::tool_icons::{self, ToolIcon};
use desktop_ui::{Spinner, column, material, muted, run, system_icon};
use gpui::{App, Context, Entity, EventEmitter, Focusable, Render, Window, prelude::*, px};

use gpui_kit_assets::IconName;
pub(super) use opening::Openings;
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

enum Choice {
    BuiltIn(Command),
    Plugin(PluginTab),
}

#[derive(Clone, PartialEq)]
struct PluginTab {
    id: String,
    kind: String,
    title: String,
}

impl PluginTab {
    fn position_in(&self, tabs: &[Self]) -> Option<usize> {
        tabs.iter()
            .position(|candidate| candidate.id == self.id && candidate.kind == self.kind)
    }

    fn tab(&self) -> Tab {
        Tab::plugin(&self.id, &self.kind, &self.title)
    }

    fn item(&self, client: &Client) -> Item {
        let source = ToolIcon::mcp(&self.id, None);
        let client = client.clone();
        Item::new(&self.title, "").artwork(move |size| {
            tool_icons::view(&client, source.as_ref(), IconName::Puzzle, size).into_any_element()
        })
    }
}

fn offers(plugins: Vec<Plugin>) -> Vec<PluginTab> {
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
            if desktop_browser::valid_plugin_pane(&plugin.id, &offer.kind)
                && !offer.title.trim().is_empty()
                && seen.insert((plugin.id.clone(), offer.kind.clone()))
            {
                items.push(PluginTab {
                    id: plugin.id.clone(),
                    kind: offer.kind,
                    title: offer.title,
                });
            }
        }
    }
    items
}

pub(super) struct Blank {
    client: Client,
    progress: Option<opening::Progress>,
    retry: bool,
    picker: Entity<Picker>,
    actions: Vec<Command>,
    plugins: Vec<PluginTab>,
    loading: Option<gpui::Task<()>>,
}

impl EventEmitter<Choice> for Blank {}

impl Blank {
    fn new(
        client: Client,
        machine: &desktop_core::navigation::Machine,
        progress: Option<opening::Progress>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let actions: Vec<_> = tab_actions(machine, client.is_remote(), client.is_runner())
            .copied()
            .collect();
        let items = actions
            .iter()
            .map(|(command, title, icon)| {
                let (name, aliases) = match command {
                    Command::SideChat => ("text.bubble", "new chat"),
                    Command::Browser => ("globe", "new browser"),
                    Command::Terminal => ("terminal", "new terminal"),
                    Command::File => ("doc.text.magnifyingglass", "open file"),
                    Command::Changes => ("plusminus", "review changes diff"),
                    #[cfg(feature = "screen")]
                    Command::Screen => ("display", "open desktop screen sharing"),
                    #[cfg(feature = "screen")]
                    Command::Simulator => ("iphone", "open simulator"),
                    _ => return Item::new(*title, "").icon(*icon),
                };
                let icon = *icon;
                Item::new(*title, "").terms(aliases).artwork(move |size| {
                    system_icon(name, icon, size as u8)
                        .points(13)
                        .natural_size()
                        .into_any_element()
                })
            })
            .collect();
        let labels = desktop_ui::choices::Labels {
            prompt: "Search",
            search: "Search new tab options",
            empty: "No matching options",
        };
        let picker = cx.new(|cx| Picker::new(items, labels, window, cx).with_inline_navigation(cx));
        cx.subscribe(&picker, |this, _, pick, cx| {
            if this.progress.is_some() {
                return;
            }
            let Pick::Selected(index) = *pick else { return };
            if let Some(command) = this.actions.get(index) {
                cx.emit(Choice::BuiltIn(*command));
            } else if let Some(tab) = this.plugins.get(index - this.actions.len()) {
                cx.emit(Choice::Plugin(tab.clone()));
            }
        })
        .detach();
        let mut view = Self {
            client,
            progress,
            retry: false,
            picker,
            actions: actions.into_iter().map(|(command, _, _)| command).collect(),
            plugins: Vec::new(),
            loading: None,
        };
        view.refresh_plugins(cx);
        view
    }

    pub(super) fn refresh_plugins(&mut self, cx: &mut Context<Self>) {
        if self.client.is_runner() || self.client.is_worktree_preview() {
            return;
        }
        let client = self.client.clone();
        self.loading = Some(run(
            cx,
            async move { client.get::<Vec<Plugin>>("/v1/mcps").await },
            |this, result, cx| {
                this.loading = None;
                let tabs = offers(result.unwrap_or_default());
                if this.plugins == tabs {
                    return;
                }
                let items = tabs.iter().map(|tab| tab.item(&this.client)).collect();
                this.picker.update(cx, |picker, cx| {
                    picker.replace_after(
                        this.actions.len(),
                        items,
                        |index| this.plugins.get(index)?.position_in(&tabs),
                        cx,
                    )
                });
                this.plugins = tabs;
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
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let half_pixel = px(0.5 / window.scale_factor());
        let center = column()
            .size_full()
            .items_center()
            .justify_center()
            .pl(px(20.) + half_pixel)
            .pt(px(20.) + half_pixel)
            .pr(px(20.) - half_pixel)
            .pb(px(20.) - half_pixel);
        if let Some(progress) = self.progress {
            return center
                .track_focus(&self.picker.read(cx).focus_handle(cx))
                .gap(px(8.))
                .child(Spinner::new())
                .child(muted(progress.label(), cx))
                .into_any_element();
        }
        let rows = self.actions.len() + self.plugins.len();
        let card = column()
            .w_full()
            .max_w(px(220.))
            .h(px((41. + rows as f32 * 24.).min(430.)))
            .max_h_full()
            .rounded(px(18.))
            .child(self.picker.clone());
        center
            .child(material::inline_card(card, cx))
            .when(self.retry, |center| {
                center.child(muted("Couldn’t open this tab. Try again.", cx).mt(px(12.)))
            })
            .into_any_element()
    }
}

impl Desk {
    pub(super) fn refresh_tab_plugins(&self, cx: &mut Context<Self>) {
        for content in self.views.values() {
            if let Content::Blank(view) = content {
                view.update(cx, |blank, cx| blank.refresh_plugins(cx));
            }
        }
    }

    pub(super) fn blank_view(
        &self,
        id: String,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Content {
        let progress = self.opening_tabs.progress(&id);
        let view =
            cx.new(|cx| Blank::new(self.client.clone(), &self.machine, progress, window, cx));
        cx.subscribe_in(
            &view,
            window,
            move |this, sender, choice: &Choice, window, cx| {
                let Some(pane) = this.current() else {
                    return;
                };
                if !this.visible
                    || this.modal_open()
                    || window.has_active_prompt()
                    || this.opening_tabs.reserved(&id)
                    || pane.id != id
                    || !LocalTab::is_blank(pane)
                    || this.state.selected.as_ref() != Some(&pane.workspace_id)
                    || !matches!(this.views.get(&id), Some(Content::Blank(current)) if current == sender)
                {
                    return;
                }
                match choice {
                    Choice::BuiltIn(command) => this.tab(*command, window, cx),
                    Choice::Plugin(tab)
                        if !this.client.is_runner()
                            && this.offline.is_none()
                            && sender.read(cx).loading.is_none()
                            && sender.read(cx).plugins.contains(tab) => {
                        this.create(tab.tab(), None, window, cx)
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
            return;
        };
        if self.local_tab_workspace(&ws).is_none() {
            return;
        }
        if !self.client.is_runner()
            && self.offline.is_none()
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
    fn a_plugin_selection_tracks_the_offering_across_renames_and_reordering() {
        let tab = |id: &str, kind: &str, title: &str| PluginTab {
            id: id.into(),
            kind: kind.into(),
            title: title.into(),
        };
        let selected = tab("first", "view", "Old");
        let refreshed = [
            tab("other", "view", "Old"),
            tab("first", "list", "Old"),
            tab("first", "view", "New"),
        ];
        assert_eq!(selected.position_in(&refreshed), Some(2));
        assert_eq!(selected.position_in(&refreshed[..2]), None);
    }

    #[test]
    fn invalid_plugin_identifiers_are_never_offered_by_the_tab_picker() {
        let plugins = serde_json::from_value(json!([
            {"id":"..","enabled":true,"capabilities":{"panes":[{"type":"list","title":"First"}]}},
            {"id":"normal","enabled":true,"capabilities":{"panes":[
                {"type":".","title":"Invalid"},
                {"type":"\r","title":"Control"},
                {"type":"  ","title":"Blank"}
            ]}}
        ]))
        .unwrap();
        assert!(offers(plugins).is_empty());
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
            tabs.remove(0).tab().body(),
            json!({"providerId":"plugin:first","paneType":"view","title":"First"})
        );
    }
}
