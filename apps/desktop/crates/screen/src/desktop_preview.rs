use crate::{
    ScreenPane,
    api::Info,
    display::fit,
    session::{Picture, Snapshot},
    setup,
};
use desktop_core::{Client, ConnectionId, navigation::Machine};
use gpui::{prelude::*, *};
use gpui_component::ActiveTheme;
use std::sync::Arc;
use uuid::Uuid;

#[cfg(test)]
mod tests;

pub struct DesktopPreview {
    source: Source,
    watching: Option<Watch>,
}

struct Watch {
    _availability: Subscription,
    active: Option<ObservedPane>,
}

struct ObservedPane {
    pane: WeakEntity<ScreenPane>,
    _changes: Subscription,
}

impl DesktopPreview {
    pub fn for_machine(client: &Client, machine: &Machine, cx: &mut App) -> Option<Entity<Self>> {
        let source = Source::for_machine(client, machine)?;
        let pane = source.live_pane(cx)?;
        Some(cx.new(|cx| Self {
            source,
            watching: Some(Watch::new(Some(pane), cx)),
        }))
    }

    pub fn observe_availability<T: 'static>(
        cx: &mut Context<T>,
        changed: impl FnMut(&mut T, &mut Context<T>) + 'static,
    ) -> Subscription {
        cx.observe_global::<Desktops>(changed)
    }

    pub fn set_visible(&mut self, visible: bool, cx: &mut Context<Self>) {
        if self.watching.is_some() == visible {
            return;
        }
        self.watching = visible.then(|| Watch::new(self.source.live_pane(cx), cx));
        cx.notify();
    }

    fn refresh(&mut self, cx: &mut Context<Self>) {
        let Some(watch) = &mut self.watching else {
            return;
        };
        let next = self.source.live_pane(cx);
        if let (Some(current), Some(pane)) = (&watch.active, &next)
            && &current.pane == pane
        {
            return;
        }
        watch.active = next.map(|pane| ObservedPane::new(&pane, cx));
        cx.notify();
    }

    fn picture(&self, cx: &App) -> Option<Arc<Picture>> {
        let pane = self.watching.as_ref()?.active.as_ref()?.pane.upgrade()?;
        self.source.pane_picture(pane.read(cx)).cloned()
    }
}

impl Watch {
    fn new(pane: Option<Entity<ScreenPane>>, cx: &mut Context<DesktopPreview>) -> Self {
        Self {
            _availability: DesktopPreview::observe_availability(cx, DesktopPreview::refresh),
            active: pane.map(|pane| ObservedPane::new(&pane, cx)),
        }
    }
}

impl ObservedPane {
    fn new(pane: &Entity<ScreenPane>, cx: &mut Context<DesktopPreview>) -> Self {
        Self {
            pane: pane.downgrade(),
            _changes: cx.observe(pane, |_, _, cx| cx.notify()),
        }
    }
}

impl Render for DesktopPreview {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if self.watching.is_none() {
            return Empty.into_any_element();
        }
        let Some(picture) = self.picture(cx) else {
            return div()
                .size_full()
                .flex()
                .items_center()
                .justify_center()
                .text_color(cx.theme().muted_foreground)
                .child("Desktop preview unavailable")
                .into_any_element();
        };
        let grey = if cx.theme().is_dark() {
            0x292929
        } else {
            0xe6e6e6
        };
        div()
            .size_full()
            .bg(rgb(grey))
            .overflow_hidden()
            .child(
                canvas(
                    |_, _, _| (),
                    move |area, _, window, _| {
                        let (bounds, scale) = fit(area, picture.presented(), f32::INFINITY);
                        if scale > 0. {
                            picture.paint(bounds, px(0.), window);
                        }
                    },
                )
                .size_full(),
            )
            .into_any_element()
    }
}

#[derive(Default)]
struct Desktops(Vec<WeakEntity<ScreenPane>>);

impl Global for Desktops {}

pub(super) fn track(cx: &mut Context<ScreenPane>) {
    let mut previous = None;
    cx.observe_self(move |pane, cx| {
        let active = pane
            .view
            .desktop
            .as_ref()
            .filter(|source| source.pane_picture(pane).is_some());
        if previous.as_ref() == active {
            return;
        }
        previous = active.cloned();
        let weak = cx.weak_entity();
        let desktops = cx.default_global::<Desktops>();
        desktops.0.retain(|item| item != &weak);
        if active.is_some() {
            desktops.0.push(weak);
        }
    })
    .detach();

    let weak = cx.weak_entity();
    cx.on_release(move |_, cx| {
        if cx
            .try_global::<Desktops>()
            .is_some_and(|list| list.0.contains(&weak))
        {
            cx.global_mut::<Desktops>().0.retain(|item| item != &weak);
        }
    })
    .detach();
}

#[derive(PartialEq, Eq)]
pub(crate) struct Source {
    connection: ConnectionId,
    server: String,
    instance: String,
    platform: String,
}

impl Source {
    pub(crate) fn from_info(client: &Client, info: &Info) -> Option<Self> {
        if !setup::advertises_sharing(info) {
            return None;
        }
        Self::new(
            client,
            info.id.as_deref()?,
            info.machine_id.as_deref()?,
            &info.platform,
        )
    }

    fn for_machine(client: &Client, machine: &Machine) -> Option<Self> {
        if !machine.supports("screen-sharing-v1") {
            return None;
        }
        Self::new(
            client,
            &machine.id,
            machine.machine_id.as_deref()?,
            &machine.platform,
        )
    }

    fn new(client: &Client, server: &str, instance: &str, platform: &str) -> Option<Self> {
        if !client.is_remote() || server.trim().is_empty() || instance.trim().is_empty() {
            return None;
        }
        Some(Self {
            connection: client.connection_id(),
            server: server.into(),
            instance: instance.into(),
            platform: platform.into(),
        })
    }

    fn live_pane(&self, cx: &App) -> Option<Entity<ScreenPane>> {
        cx.try_global::<Desktops>()?
            .0
            .iter()
            .rev()
            .filter_map(WeakEntity::upgrade)
            .find(|pane| self.pane_picture(pane.read(cx)).is_some())
    }

    fn pane_picture<'a>(&self, pane: &'a ScreenPane) -> Option<&'a Arc<Picture>> {
        if !pane.visible || pane.simulator || pane.client.connection_id() != self.connection {
            return None;
        }
        self.picture(&pane.view)
    }

    fn picture<'a>(&self, view: &'a Snapshot) -> Option<&'a Arc<Picture>> {
        if view.desktop.as_deref() != Some(self)
            || !view.live()
            || view.notice.is_some()
            || view.pending().is_some()
        {
            return None;
        }
        let display = view.display()?.id.as_str();
        let supported = match (self.platform.as_str(), view.provider) {
            ("darwin", "v2") => Uuid::parse_str(display).is_ok(),
            ("linux", "VNC") => matches!(display, "vnc:desktop" | "vnc:screen"),
            ("win32", "VNC") => display == "vnc:screen",
            _ => false,
        };
        let picture = view.picture.as_ref()?;
        (supported && picture.width > 0 && picture.height > 0 && !picture.stripes.is_empty())
            .then_some(picture)
    }
}
