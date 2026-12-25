use super::{PluginApp, registry::Registry};
use crate::{Line, TranscriptPane};
use desktop_browser::{BrowserPane, PluginAppResource, PluginDisplayMode};
use desktop_core::{Client, ConnectionId};
use gpui::{App, AppContext, Context, Entity, EntityId, Focusable, Global, Subscription, Window};
use std::{cell::Cell, rc::Rc};

const CACHE_CAPACITY: usize = 6;

type Open = dyn Fn(super::PluginAppRequest, &mut Window, &mut App) -> bool;
type SendMessage = dyn Fn(&PluginAppResource, String, &mut Window, &mut App);
type Resolver = dyn Fn(&str, &App) -> Option<Client>;

pub(super) struct Host {
    pub open: Box<Open>,
    pub send: Box<SendMessage>,
}

pub(super) struct PipOwner(pub EntityId);
impl Global for PipOwner {}

pub(super) struct Page {
    pub app: PluginApp,
    pub browser: Entity<BrowserPane>,
    pub visible: Rc<Cell<bool>>,
    pub(super) connection: ConnectionId,
    _observation: Subscription,
}

#[derive(Default)]
pub(crate) struct PluginApps {
    machine: Option<String>,
    pub(super) host: Option<Rc<Host>>,
    resolver: Option<Box<Resolver>>,
    pub(super) registry: Registry,
    pages: Vec<Page>,
    pub(crate) covered: bool,
    pub(super) live_preview: bool,
}

impl PluginApps {
    pub fn new(window: &Window, cx: &mut Context<TranscriptPane>) -> Self {
        cx.observe_global_in::<PipOwner>(window, |pane, window, cx| {
            if cx.global::<PipOwner>().0 != cx.entity_id() {
                pane.dismiss_plugin_pip(window, cx);
            }
        })
        .detach();
        Self::default()
    }

    pub fn reconcile(&mut self, rows: &[Line]) -> bool {
        let Some(machine) = &self.machine else {
            return false;
        };
        let lost_pip = self.registry.reconcile(rows, machine);
        self.pages
            .retain(|page| self.registry.get(&page.app).is_some());
        lost_pip
    }

    pub(super) fn client(&self, app: &PluginApp, local: &Client, cx: &App) -> Option<Client> {
        let owner = app.machine_id.as_deref()?;
        if Some(owner) == self.machine.as_deref() {
            Some(local.clone())
        } else {
            self.resolver.as_ref()?(owner, cx)
        }
    }

    pub(super) fn page(&self, app: &PluginApp) -> Option<&Page> {
        self.pages.iter().find(|page| &page.app == app)
    }

    pub(super) fn connected_page(
        &self,
        app: &PluginApp,
        local: &Client,
        cx: &App,
    ) -> Option<&Page> {
        let page = self.page(app)?;
        let client = self.client(app, local, cx)?;
        (page.connection == client.connection_id()).then_some(page)
    }

    pub(super) fn suspend(&mut self, app: &PluginApp) {
        self.pages.retain(|page| &page.app != app);
    }

    pub(crate) fn begin_draw(&mut self) {
        let mut overflow = self.pages.len().saturating_sub(CACHE_CAPACITY);
        let pip = self.registry.pip();
        self.pages.retain(|page| {
            let visible = page.visible.replace(false);
            if overflow > 0 && !visible && !pip.is_some_and(|entry| entry.app == page.app) {
                overflow -= 1;
                return false;
            }
            true
        });
    }
}

impl TranscriptPane {
    pub(super) fn mount_plugin(
        &mut self,
        app: &PluginApp,
        client: Client,
        mode: PluginDisplayMode,
        window: &mut Window,
        cx: &mut Context<TranscriptPane>,
    ) -> &Page {
        let page = self
            .plugins
            .pages
            .iter()
            .position(|page| page.app == *app)
            .map(|index| self.plugins.pages.remove(index))
            .filter(|page| page.connection == client.connection_id())
            .unwrap_or_else(|| Page::new(self, app, client, mode, window, cx));
        self.plugins.pages.push(page);
        self.plugins.pages.last().unwrap()
    }
}

impl Page {
    fn new(
        owner: &TranscriptPane,
        app: &PluginApp,
        client: Client,
        mode: PluginDisplayMode,
        window: &mut Window,
        cx: &mut Context<TranscriptPane>,
    ) -> Self {
        let host = cx.weak_entity();
        let origin = app.clone();
        let connection = client.connection_id();
        let browser = cx.new(|cx| {
            let source = cx.entity_id();
            BrowserPane::plugin_app(client, app, mode, window, cx)
                .with_plugin_panes(!owner.bot_conversation())
                .with_pip_session(owner.client.connection_id(), &owner.session_id, cx)
                .on_browser_route(move |route, window, cx| {
                    let Some(pane) = host.upgrade() else {
                        return false;
                    };
                    TranscriptPane::plugin_route(&pane, &origin, source, route, window, cx)
                })
        });
        let observed = app.clone();
        let observation = cx.observe(&browser, move |pane, browser, cx| {
            if let Some(entry) = pane.plugins.registry.get(&observed)
                && entry.mode == PluginDisplayMode::Inline
                && !pane.inline_suspended()
                && pane
                    .plugins
                    .page(&observed)
                    .is_some_and(|page| page.browser == browser)
            {
                pane.list.remeasure_items(entry.row..entry.row + 1);
                cx.notify();
            }
        });
        Self {
            app: app.clone(),
            browser,
            connection,
            visible: Rc::default(),
            _observation: observation,
        }
    }
}

impl TranscriptPane {
    pub fn with_plugin_apps(
        mut self,
        open: impl Fn(super::PluginAppRequest, &mut Window, &mut App) -> bool + 'static,
        send: impl Fn(&PluginAppResource, String, &mut Window, &mut App) + 'static,
    ) -> Self {
        if self.subagent.is_some() {
            return self;
        }
        self.plugins.host = Some(Rc::new(Host {
            open: Box::new(open),
            send: Box::new(send),
        }));
        self
    }

    pub fn set_plugin_machine(&mut self, machine: &str, cx: &mut Context<Self>) {
        let machine = machine.trim();
        let machine = (!machine.is_empty()).then_some(machine);
        if self.plugins.machine.as_deref() == machine {
            return;
        }
        self.plugins.machine = machine.map(str::to_owned);
        self.plugins.pages.clear();
        self.plugins.registry = Registry::default();
        self.plugins.reconcile(&self.rows);
        self.remeasure_apps(cx);
    }

    pub fn set_plugin_client_resolver(
        &mut self,
        resolve: impl Fn(&str, &App) -> Option<Client> + 'static,
        cx: &mut Context<Self>,
    ) {
        self.plugins.resolver = Some(Box::new(resolve));
        self.remeasure_apps(cx);
    }

    pub(crate) fn remeasure_apps(&self, cx: &mut Context<Self>) {
        for (index, line) in self.rows.iter().enumerate() {
            if line.plugin().is_some() {
                self.list.remeasure_items(index..index + 1);
            }
        }
        cx.notify();
    }

    pub fn has_plugin_tab(&self, resource: &PluginAppResource) -> bool {
        self.plugins.registry.has_tab(resource)
    }

    pub fn cover(&mut self, covered: bool, cx: &mut Context<Self>) {
        if self.plugins.covered != covered {
            self.plugins.covered = covered;
            cx.notify();
        }
    }

    pub(super) fn page_visible(&self, page: &Page) -> bool {
        if self.plugins.covered || self.plugin_obscured() {
            return false;
        }
        match self.plugins.registry.pip() {
            Some(pip) => pip.app == page.app,
            None => !self.plugins.live_preview && page.visible.get(),
        }
    }

    pub(crate) fn plugin_focused(&self, window: &Window, cx: &App) -> bool {
        self.plugins.pages.iter().any(|page| {
            self.page_visible(page) && page.browser.focus_handle(cx).contains_focused(window, cx)
        })
    }
}
