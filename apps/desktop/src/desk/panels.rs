mod resize;
pub(super) use resize::Resize;

use super::{Desk, inspect::Details, sidebar::SidebarButton};
use crate::{
    controls::{keyboard_button, tool},
    profile::ServerState,
};
use desktop_inspector::InspectorTab;
use desktop_ui::column;
use gpui::{
    BoxShadow, Context, Div, EntityId, Pixels, Stateful, Window, black, div, prelude::*, px,
};
use gpui_kit_assets::IconName;

const GRIP_WIDTH: f32 = 5.;
const MIN_CONTENT_WIDTH: f32 = 320.;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Side {
    Sidebar,
    Inspector,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Header {
    Titlebar,
    DrawerModePicker,
}

use Side::*;

impl Side {
    pub(super) fn action_title(self, visible: bool) -> &'static str {
        match (self, visible) {
            (Sidebar, true) => "Hide Sidebar",
            (Sidebar, false) => "Show Sidebar",
            (Inspector, true) => "Hide Inspector",
            (Inspector, false) => "Show Inspector",
        }
    }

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

    pub(super) const fn threshold(self) -> u16 {
        match self {
            Sidebar => 720,
            Inspector => 960,
        }
    }

    fn docked(self, width: f32, docked: bool) -> bool {
        if docked {
            width >= f32::from(self.threshold())
        } else {
            width > f32::from(self.threshold()) + 40.
        }
    }

    fn resize(self, state: &mut ServerState, width: f32) -> bool {
        if !width.is_finite() {
            return false;
        }
        let (min, max) = self.bounds();
        let next = width.round().clamp(min, max);
        if self.width(state) == next {
            return false;
        }
        match self {
            Sidebar => state.sidebar_width = next,
            Inspector => state.inspector_width = next,
        }
        true
    }

    fn grip(self, width: f32) -> Div {
        let inset = px(width - (GRIP_WIDTH - 1.) / 2.);
        let handle = div()
            .absolute()
            .top(px(crate::appearance::TITLEBAR_HEIGHT))
            .bottom_0()
            .w(px(GRIP_WIDTH))
            .occlude()
            .cursor_col_resize();
        match self {
            Sidebar => handle.left(inset),
            Inspector => handle.right(inset),
        }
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

    fn limit(self, side: Side, state: &ServerState, viewport: f32) -> u16 {
        let (min, max) = side.bounds();
        if side == Inspector && self.sidebar && state.sidebar {
            return (viewport - Sidebar.width(state) - MIN_CONTENT_WIDTH).clamp(min, max) as u16;
        }
        max as u16
    }

    fn can_resize(self, side: Side, state: &ServerState) -> bool {
        self.drawer.is_none() && self.docks(side) && self.visible(side, state)
    }

    pub(super) fn header(self, side: Side, state: &ServerState) -> Option<Header> {
        if !self.visible(side, state) {
            return None;
        }
        if self.docks(side) {
            return Some(Header::Titlebar);
        }
        (side == Sidebar).then_some(Header::DrawerModePicker)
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

#[derive(Clone, Copy, PartialEq, Eq)]
struct Column {
    side: Side,
    profile: EntityId,
    view: EntityId,
    limit: u16,
}

struct Drag {
    column: Column,
    press: Option<Press>,
}

struct Press {
    x: Pixels,
    width: f32,
    latest: Option<f32>,
}

#[derive(Debug, PartialEq, Eq)]
enum Motion {
    Interrupted,
    Unchanged,
    Resized,
}

impl Drag {
    fn new(column: Column) -> Self {
        Self {
            column,
            press: None,
        }
    }

    fn press(&mut self, width: f32, x: Pixels) {
        self.press = Some(Press {
            x,
            width,
            latest: None,
        });
    }

    fn resize(&mut self, target: Option<Column>, state: &mut ServerState, x: Pixels) -> Motion {
        let Some(press) = &mut self.press else {
            return Motion::Interrupted;
        };
        let side = self.column.side;
        let current = side.width(state);
        if target != Some(self.column) || current != press.latest.unwrap_or(press.width) {
            return Motion::Interrupted;
        }
        let delta = f32::from(x - press.x);
        let limit = f32::from(self.column.limit);
        let initial = press.width.min(limit);
        let proposed = match side {
            Sidebar => initial + delta,
            Inspector => initial - delta,
        };
        let width = if proposed.round() >= limit {
            press.width.max(limit)
        } else {
            proposed
        };
        if width == current || !side.resize(state, width) {
            return Motion::Unchanged;
        }
        press.latest = Some(side.width(state));
        Motion::Resized
    }

    fn finish(
        &mut self,
        profile: EntityId,
        state: &ServerState,
        saved: Option<&ServerState>,
    ) -> bool {
        let Some(press) = self.press.take() else {
            return false;
        };
        let side = self.column.side;
        let width = side.width(state);
        self.column.profile == profile
            && press.latest == Some(width)
            && saved.map_or(press.width, |s| side.width(s)) != width
    }
}

impl Desk {
    pub(super) fn docked_sidebar(&self) -> bool {
        self.panels.sidebar && self.state.sidebar
    }

    pub(super) fn column_width(&self, side: Side, window: &Window) -> f32 {
        let limit = self
            .panels
            .limit(side, &self.state, window.viewport_size().width.into());
        side.width(&self.state).min(f32::from(limit))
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
            self.refresh_palette_workspaces(cx);
            cx.notify();
        }
    }

    pub(super) fn inspector_panel(&self, details: &Details, width: f32, cx: &Context<Self>) -> Div {
        let header = self.panels.header(Inspector, &self.state);
        let drawer_search = header.is_none() && details.view.read(cx).tab() == InspectorTab::Files;
        column()
            .h_full()
            .w(px(width))
            .flex_none()
            .bg(crate::appearance::sidebar(cx))
            .when(header.is_some(), |panel| {
                panel.child(self.inspector_header(details, cx))
            })
            .child(
                div()
                    .w_full()
                    .flex_1()
                    .min_h_0()
                    .child(details.view.clone()),
            )
            .when(drawer_search, |panel| {
                panel.child(self.file_search_button(cx).ml_auto().mr(px(7.)).mb(px(6.)))
            })
    }

    pub(super) fn file_search_button(&self, cx: &Context<Self>) -> Stateful<Div> {
        tool(
            "find-files",
            "Search files and show file actions",
            IconName::Search,
            cx,
        )
        .map(|button| keyboard_button(button, cx))
        .on_sidebar_action(cx, |desk, _, window, cx| {
            if let Some(details) = &desk.inspector {
                details
                    .view
                    .update(cx, |view, cx| view.search_files(window, cx));
            }
        })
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
            .role(gpui::Role::Button)
            .aria_label(side.action_title(true))
            .on_sidebar_action(cx, move |this, event, window, cx| {
                if event.standard_click() && this.panels.drawer == Some(side) {
                    this.close_drawer(window, cx);
                }
            });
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

#[test]
fn compact_drawers_replace_only_their_own_titlebars() {
    let mut state = ServerState {
        sidebar: true,
        inspector: true,
        inspector_width: 300.,
        ..Default::default()
    };
    let mut panels = Panels::new(1080.);
    assert_eq!(panels.header(Sidebar, &state), Some(Header::Titlebar));
    assert_eq!(panels.header(Inspector, &state), Some(Header::Titlebar));

    panels.set(Sidebar, false, &mut state);
    panels.update(680.);
    panels.set(Sidebar, true, &mut state);
    panels.update(740.);
    assert_eq!(
        panels.header(Sidebar, &state),
        Some(Header::DrawerModePicker)
    );

    panels.set(Inspector, true, &mut state);
    assert_eq!(panels.header(Sidebar, &state), None);
    assert!(panels.visible(Inspector, &state));
    assert_eq!(panels.header(Inspector, &state), None);

    panels.update(980.);
    assert_eq!(panels.header(Sidebar, &state), None);
    panels.set(Sidebar, true, &mut state);
    assert_eq!(panels.header(Sidebar, &state), Some(Header::Titlebar));
    assert!(panels.visible(Inspector, &state));
    assert_eq!(panels.header(Inspector, &state), None);

    panels.update(1080.);
    assert_eq!(panels.header(Inspector, &state), Some(Header::Titlebar));
}

#[cfg(test)]
mod tests;
