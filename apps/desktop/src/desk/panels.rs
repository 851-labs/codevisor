use super::{Desk, inspect::Details};
use crate::profile::ServerState;
use desktop_ui::column;
use gpui::{
    BoxShadow, Context, Div, DragMoveEvent, EntityId, Render, Stateful, Window, black, div,
    prelude::*, px,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Side {
    Sidebar,
    Inspector,
}

use Side::*;

impl Side {
    fn bounds(self) -> (f32, f32) {
        match self {
            Sidebar => (260., 360.),
            Inspector => (220., 400.),
        }
    }

    pub(super) fn width(self, state: &ServerState) -> f32 {
        let width = match self {
            Sidebar => state.sidebar_width,
            Inspector => state.inspector_width,
        };
        let (min, max) = self.bounds();
        width.clamp(min, max)
    }

    fn threshold(self) -> f32 {
        match self {
            Sidebar => 720.,
            Inspector => 960.,
        }
    }

    fn docked(self, width: f32, docked: bool) -> bool {
        if docked {
            width >= self.threshold()
        } else {
            width > self.threshold() + 40.
        }
    }

    fn resize(self, state: &mut ServerState, width: f32) -> bool {
        if !width.is_finite() {
            return false;
        }
        let (min, max) = self.bounds();
        let next = width.round().clamp(min, max);
        let current = match self {
            Sidebar => &mut state.sidebar_width,
            Inspector => &mut state.inspector_width,
        };
        if *current == next {
            return false;
        }
        *current = next;
        true
    }
}

#[derive(PartialEq, Eq, Clone, Copy, Debug)]
pub(super) struct Panels {
    sidebar: bool,
    inspector: bool,
    pub(super) drawer: Option<Side>,
}

impl Panels {
    pub(super) fn new(width: f32) -> Self {
        let mut value = Self {
            sidebar: true,
            inspector: true,
            drawer: None,
        };
        value.update(width);
        value
    }

    fn docks(self, side: Side) -> bool {
        match side {
            Sidebar => self.sidebar,
            Inspector => self.inspector,
        }
    }

    fn update(&mut self, width: f32) -> bool {
        if !width.is_finite() || width <= 0. {
            return false;
        }
        let before = *self;
        self.sidebar = Sidebar.docked(width, self.sidebar);
        self.inspector = Inspector.docked(width, self.inspector);
        if self.drawer.is_some_and(|side| self.docks(side)) {
            self.drawer = None;
        }
        *self != before
    }

    pub(super) fn visible(self, side: Side, state: &ServerState) -> bool {
        if !self.docks(side) {
            return self.drawer == Some(side);
        }
        match side {
            Sidebar => state.sidebar,
            Inspector => state.inspector,
        }
    }

    fn set(&mut self, side: Side, visible: bool, state: &mut ServerState) {
        if self.docks(side) {
            match side {
                Sidebar => state.sidebar = visible,
                Inspector => state.inspector = visible,
            }
        } else if visible {
            self.drawer = Some(side);
        } else if self.drawer == Some(side) {
            self.drawer = None;
        }
    }
}

#[derive(Clone, Copy)]
pub(super) struct Resize(Side, EntityId);

impl Render for Resize {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        gpui::Empty
    }
}

impl Desk {
    pub(super) fn docked_sidebar(&self) -> bool {
        self.panels.sidebar && self.state.sidebar
    }

    pub(super) fn docked_inspector(&self) -> bool {
        self.panels.inspector && self.inspector.is_some()
    }

    pub(super) fn panel_visibility(
        &mut self,
        side: Side,
        visible: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.panels.set(side, visible, &mut self.state);
        if self.panels.docks(side) {
            self.profile.update(cx, |profile, _| {
                let memory = profile.preferences.sidebar.edit(self.owner.direct_origin());
                match side {
                    Sidebar => memory.docked_sidebar = Some(visible),
                    Inspector => memory.docked_inspector = Some(visible),
                }
            });
            self.save(cx);
        }
        self.update_inspector(window, cx);
        cx.notify();
    }

    pub(super) fn toggle_panel(&mut self, side: Side, window: &mut Window, cx: &mut Context<Self>) {
        let visible = self.panels.visible(side, &self.state);
        self.panel_visibility(side, !visible, window, cx);
    }

    pub(super) fn close_drawer(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.panels.drawer.take().is_some() {
            self.update_inspector(window, cx);
            self.focus_current(window, cx);
            cx.notify();
        }
    }

    pub(super) fn resize_window(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.panels.update(window.viewport_size().width.into()) && self.visible {
            self.update_inspector(window, cx);
            cx.notify();
        }
    }

    pub(super) fn resize_column(
        &mut self,
        e: &DragMoveEvent<Resize>,
        _: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Resize(side, owner) = *e.drag(cx);
        if owner != cx.entity_id() || !self.panels.docks(side) {
            return;
        }
        let x = e.event.position.x - e.bounds.origin.x;
        let width = match side {
            Sidebar => x,
            Inspector => e.bounds.size.width - x,
        };
        if side.resize(&mut self.state, width.into()) {
            self.save(cx);
            cx.notify();
        }
    }

    pub(super) fn resize_handle(&self, side: Side, cx: &Context<Self>) -> Stateful<Div> {
        let offset = px(side.width(&self.state) - 3.);
        div()
            .id(match side {
                Sidebar => "resize-sidebar",
                Inspector => "resize-inspector",
            })
            .absolute()
            .top_0()
            .bottom_0()
            .w(px(6.))
            .when(side == Sidebar, |d| d.left(offset))
            .when(side == Inspector, |d| d.right(offset))
            .cursor_col_resize()
            .on_drag(Resize(side, cx.entity_id()), |drag, _, _, cx| {
                cx.new(|_| *drag)
            })
    }

    pub(super) fn inspector_panel(&self, details: &Details, width: f32, cx: &Context<Self>) -> Div {
        column()
            .h_full()
            .w(px(width))
            .flex_none()
            .bg(crate::appearance::sidebar(cx))
            .child(self.inspector_header(details, cx))
            .child(
                div()
                    .w_full()
                    .flex_1()
                    .min_h_0()
                    .child(details.view.clone()),
            )
    }

    pub(super) fn drawer(
        &self,
        side: Side,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Option<Div> {
        let panel = match side {
            Sidebar => self.sidebar(270., window, cx),
            Inspector => self.inspector_panel(self.inspector.as_ref()?, 300., cx),
        }
        .rounded(px(12.))
        .shadow(vec![
            BoxShadow::new(px(0.), px(6.), black().opacity(0.22)).blur_radius(px(18.)),
        ])
        .overflow_hidden();

        let backdrop = div()
            .id("drawer-backdrop")
            .absolute()
            .inset_0()
            .occlude()
            .bg(black().opacity(0.12))
            .on_click(cx.listener(|this, _, window, cx| this.close_drawer(window, cx)));
        let inset = px(8.);
        let content = div()
            .id("drawer-content")
            .absolute()
            .top(inset)
            .bottom(inset)
            .when(side == Sidebar, |d| d.left(inset))
            .when(side == Inspector, |d| d.right(inset))
            .occlude()
            .child(panel);
        Some(div().absolute().inset_0().child(backdrop).child(content))
    }
}

#[cfg(test)]
mod tests;
