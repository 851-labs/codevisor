#[cfg(all(test, feature = "ui-frames"))]
mod tests;

use super::Desk;
use crate::layout::Layout;
use gpui::{
    AnyElement, App, Bounds, Context, Element, ElementId, FocusHandle, GlobalElementId,
    InspectorElementId, LayoutId, Pixels, Window, prelude::*,
};
use gpui_component::WindowExt;

struct PaneFocus<F> {
    key: ElementId,
    child: AnyElement,
    covered: bool,
    entered: Option<F>,
}

impl<F> Element for PaneFocus<F>
where
    F: FnOnce(&mut Window, &mut App) + 'static,
{
    type RequestLayoutState = ();
    type PrepaintState = ();

    fn id(&self) -> Option<ElementId> {
        Some(self.key.clone())
    }

    fn source_location(&self) -> Option<&'static std::panic::Location<'static>> {
        None
    }

    fn request_layout(
        &mut self,
        _: Option<&GlobalElementId>,
        _: Option<&InspectorElementId>,
        window: &mut Window,
        cx: &mut App,
    ) -> (LayoutId, ()) {
        (self.child.request_layout(window, cx), ())
    }

    fn prepaint(
        &mut self,
        id: Option<&GlobalElementId>,
        _: Option<&InspectorElementId>,
        _: Bounds<Pixels>,
        _: &mut (),
        window: &mut Window,
        cx: &mut App,
    ) {
        let handle = self.child.prepaint(window, cx);
        let Some(id) = id else { return };
        let blocked = self.covered || window.has_active_prompt() || cx.has_active_drag();
        let entered = window.with_element_state(id, |previous: Option<bool>, _| {
            let inside = handle.is_some();
            let had_focus = previous.unwrap_or(inside);
            (
                inside && !had_focus && !blocked,
                if blocked { had_focus } else { inside },
            )
        });
        if entered && let (Some(handle), Some(select)) = (handle, self.entered.take()) {
            after_entry(window, cx, handle, select);
        }
    }

    fn paint(
        &mut self,
        _: Option<&GlobalElementId>,
        _: Option<&InspectorElementId>,
        _: Bounds<Pixels>,
        _: &mut (),
        _: &mut (),
        window: &mut Window,
        cx: &mut App,
    ) {
        self.child.paint(window, cx);
    }
}

fn after_entry(
    window: &mut Window,
    cx: &mut App,
    handle: FocusHandle,
    select: impl FnOnce(&mut Window, &mut App) + 'static,
) {
    window.defer(cx, move |window, cx| {
        if handle.is_focused(window) && handle.is_rendered(window) {
            select(window, cx);
        }
    });
}

struct Target {
    workspace: String,
    pane: String,
    floating: bool,
}

impl Target {
    fn selectable(&self, workspace: &str, layout: &Layout) -> bool {
        self.workspace == workspace
            && layout
                .active()
                .is_some_and(|tree| tree.contains(&self.pane))
            && self.floating == layout.is_floating(&self.pane)
            && (layout.focus != self.pane
                || (self.floating && layout.cards().last().is_some_and(|c| c.pane != self.pane)))
    }
}

impl Desk {
    pub(in crate::desk) fn observe_pane_focus(
        &self,
        id: &str,
        child: AnyElement,
        floating: bool,
        cx: &Context<Self>,
    ) -> AnyElement {
        let Some(workspace) = self.state.selected.as_ref() else {
            return child;
        };
        let target = Target {
            workspace: workspace.clone(),
            pane: id.into(),
            floating,
        };
        let owner = cx.weak_entity();
        PaneFocus {
            key: format!("pane-focus-{workspace}-{id}").into(),
            child,
            covered: !self.panels_available() || self.panels.drawer.is_some(),
            entered: Some(move |window: &mut Window, cx: &mut App| {
                let _ = owner.update(cx, |desk, cx| desk.enter_pane(target, window, cx));
            }),
        }
        .into_any_element()
    }

    fn enter_pane(&mut self, target: Target, window: &mut Window, cx: &mut Context<Self>) {
        if !window.is_window_active()
            || window.has_active_dialog(cx)
            || !self.accepts_pane_input(&target.pane, window, cx)
        {
            return;
        }
        let Some(workspace) = &self.state.selected else {
            return;
        };
        let Some(layout) = self.state.layouts.get_mut(workspace) else {
            return;
        };
        if target.selectable(workspace, layout) {
            layout.select(&target.pane);
            self.browser_tabs.selected();
            self.activated_content(window, cx);
        }
    }

    pub(in crate::desk) fn accepts_pane_input(&self, id: &str, window: &Window, cx: &App) -> bool {
        self.panels_available()
            && !self.archived()
            && !window.has_active_prompt()
            && self.panels.drawer.is_none()
            && !cx.has_active_drag()
            && self.state.selected.as_ref().is_some_and(|workspace| {
                self.bot_pages.layout(workspace).is_none()
                    && self
                        .nav
                        .pane(id)
                        .is_some_and(|pane| &pane.workspace_id == workspace)
            })
    }

    pub(in crate::desk) fn activated_content(
        &mut self,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.cancel_selection();
        self.sections.reveal.request();
        self.show(false, window, cx);
        self.save(cx);
    }
}
