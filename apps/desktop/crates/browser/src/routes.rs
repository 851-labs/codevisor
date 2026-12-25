use crate::{BrowserEvent, BrowserPane, PluginDisplayMode};
use gpui::{App, Context, Window};
use std::rc::Rc;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum BrowserLinkDestination {
    BackgroundTab,
    ForegroundTab,
    Window,
    SplitRight,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum BrowserRoute {
    OpenLink {
        url: String,
        destination: BrowserLinkDestination,
    },
    Close,
    DeveloperTools,
    SignInReturn,
    PluginSettings(crate::PluginSettings),
    PluginMessage {
        view_id: String,
        text: String,
    },
    PluginDisplay {
        view_id: String,
        mode: PluginDisplayMode,
    },
    Favicon {
        page: String,
        reference: String,
    },
}

pub(crate) type Handler = dyn Fn(&BrowserRoute, &mut Window, &mut App) -> bool;

impl BrowserRoute {
    pub(crate) fn fallback(self) -> Option<BrowserEvent> {
        match self {
            Self::OpenLink { url, .. } => Some(BrowserEvent::NewTab(url)),
            _ => None,
        }
    }
}

impl BrowserPane {
    pub fn on_browser_route(
        mut self,
        handler: impl Fn(&BrowserRoute, &mut Window, &mut App) -> bool + 'static,
    ) -> Self {
        self.handler = Some(Rc::new(handler));
        self
    }

    pub(crate) fn route(&self, route: BrowserRoute, window: &mut Window, cx: &mut Context<Self>) {
        let handler = self.handler.clone();
        let weak = cx.weak_entity();
        let revision = self.session_revision;
        window.defer(cx, move |window, cx| {
            let Some(pane) = weak.upgrade() else { return };
            if pane.read(cx).session_revision != revision {
                return;
            }
            if matches!(route, BrowserRoute::PluginSettings(_))
                && !pane.read(cx).can_open_plugin_settings()
            {
                return;
            }
            if let BrowserRoute::Favicon { page, reference } = &route
                && !pane.read(cx).has_favicon(page, reference, cx)
            {
                return;
            }
            if handler.is_some_and(|handler| handler(&route, window, cx)) {
                return;
            }
            if matches!(route, BrowserRoute::DeveloperTools) {
                use gpui_component::{WindowExt, notification::Notification};
                window.push_notification(Notification::info("In Safari’s Develop menu, choose this Mac and select the Codevisor page to inspect."), cx);
            } else if let Some(event) = route.fallback() {
                pane.update(cx, |_, cx| cx.emit(event));
            }
        });
    }
}
