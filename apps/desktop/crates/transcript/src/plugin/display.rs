use super::{PluginApp, PluginAppRequest, PluginTab, host::PipOwner, registry::Request};
use crate::TranscriptPane;
use desktop_browser::{BrowserRoute, PluginAppResource, PluginDisplayMode};
use gpui::{App, Context, Entity, EntityId, Window};

use PluginDisplayMode::{Fullscreen, Inline, Pip};

impl gpui::EventEmitter<desktop_browser::PluginSettings> for TranscriptPane {}

impl TranscriptPane {
    pub fn set_live_preview(&mut self, visible: bool, window: &mut Window, cx: &mut Context<Self>) {
        if self.plugins.live_preview != visible {
            self.plugins.live_preview = visible;
            if visible {
                self.dismiss_plugin_pip(window, cx);
            }
            self.remeasure_apps(cx);
        }
    }

    pub fn plugin_pip_visible(&self) -> bool {
        self.plugins.registry.pip().is_some()
    }

    pub fn dismiss_plugin_pip(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(entry) = self.plugins.registry.pip().cloned() {
            self.present_app(&entry.app, Inline, false, window, cx);
        }
    }

    pub fn bound_plugin_tab(&self, tab: &PluginTab) -> bool {
        self.plugins
            .registry
            .get(&tab.resource)
            .is_some_and(|entry| entry.tab.as_ref() == Some(tab))
    }

    pub fn bind_plugin_tab(
        &mut self,
        tab: &PluginTab,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.set_plugin_display(&tab.resource, Fullscreen, window, cx)
            && let Some(row) = self.plugins.registry.bind(tab)
        {
            self.list.remeasure_items(row..row + 1);
            cx.notify();
        }
    }

    pub fn set_plugin_display(
        &mut self,
        resource: &PluginAppResource,
        mode: PluginDisplayMode,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        let Some(entry) = self.plugins.registry.get(resource) else {
            return false;
        };
        if mode != Fullscreen && entry.mode != Fullscreen {
            return false;
        }
        let app = entry.app.clone();
        self.present_app(&app, mode, false, window, cx)
    }

    pub(super) fn plugin_route(
        pane: &Entity<Self>,
        app: &PluginApp,
        source: EntityId,
        route: &BrowserRoute,
        window: &mut Window,
        cx: &mut App,
    ) -> bool {
        let current = pane.read(cx);
        let Some(host) = current.plugins.host.clone() else {
            return false;
        };
        let Some(entry) = current.plugins.registry.get(app) else {
            return false;
        };
        let page = current.plugins.connected_page(app, &current.client, cx);
        let browser = page.map(|page| page.browser.entity_id());
        let visible = page.is_some_and(|page| current.page_visible(page));
        let Some(request) = entry.request(source, browser, visible, route) else {
            return false;
        };
        match request {
            Request::Settings(target) => {
                if !page.is_some_and(|p| target.matches_app(app, p.connection)) {
                    return false;
                }
                pane.update(cx, |_, cx| cx.emit(target.clone()));
                true
            }
            Request::Message(text) => {
                if current.bot_read_only() {
                    return false;
                }
                (host.send)(app, text.to_owned(), window, cx);
                true
            }
            Request::Display(mode) => {
                if mode == Fullscreen
                    && (current.bot_conversation()
                        || !(host.open)(PluginAppRequest::Expand((**app).clone()), window, cx))
                {
                    return false;
                }
                pane.update(cx, |pane, cx| {
                    pane.plugins
                        .page(app)
                        .is_some_and(|page| page.browser.entity_id() == source)
                        && pane.present_app(app, mode, true, window, cx)
                })
            }
        }
    }

    fn present_app(
        &mut self,
        app: &PluginApp,
        mode: PluginDisplayMode,
        from_browser: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        let Some(entry) = self.plugins.registry.get(app) else {
            return false;
        };
        let previous = entry.mode;
        if previous == mode {
            return true;
        }
        if mode == Fullscreen && self.bot_conversation() {
            return false;
        }
        if mode == Pip && !from_browser && self.plugins.client(app, &self.client, cx).is_none() {
            return false;
        }
        let Some(change) = self.plugins.registry.show(app, mode) else {
            return false;
        };
        if let Some(old) = change.displaced {
            self.restore_inline(&old, window, cx);
        }
        match mode {
            Fullscreen => self.plugins.suspend(app),
            Pip => {
                let owner = cx.entity_id();
                cx.set_global(PipOwner(owner));
            }
            Inline if previous == Pip && !from_browser => self.restore_inline(app, window, cx),
            Inline => self.list.scroll_to_reveal_item(change.row),
        }
        if previous == Pip || mode == Pip {
            self.remeasure_apps(cx);
        } else {
            self.list.remeasure_items(change.row..change.row + 1);
            cx.notify();
        }
        true
    }

    fn restore_inline(&self, app: &PluginApp, window: &mut Window, cx: &mut Context<Self>) {
        let Some(page) = self.plugins.page(app) else {
            return;
        };
        page.browser.update(cx, |browser, cx| {
            browser.request_plugin_display(Inline, window, cx)
        });
        let source = page.browser.entity_id();
        let host = cx.weak_entity();
        let app = app.clone();
        window.defer(cx, move |_, cx| {
            let _ = host.update(cx, |pane, cx| {
                if let Some(entry) = pane.plugins.registry.get(&app)
                    && entry.mode == Inline
                    && let Some(page) = pane.plugins.page(&app)
                    && page.browser.entity_id() == source
                    && page
                        .browser
                        .read(cx)
                        .plugin_display()
                        .is_some_and(|display| display.mode != Inline)
                {
                    pane.plugins.suspend(&app);
                    cx.notify();
                }
            });
        });
    }
}
