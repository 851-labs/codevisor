use std::{cell::Cell, ops::Range};

use gpui::{
    Anchor, AnyElement, App, Bounds, Element, ElementId, Entity, Focusable, GlobalElementId,
    InspectorElementId, LayoutId, Pixels, Point, Window, prelude::*, px,
};
use gpui_component::popover::Popover;

use super::ModelPicker;

#[cfg(test)]
mod tests;

const GAP: Pixels = px(12.);
const INSET: Pixels = px(8.);
const PREFERRED_BELOW_HEIGHT: Pixels = px(340.);

pub(super) fn anchored(
    id: ElementId,
    popover: Popover,
    picker: Option<Entity<ModelPicker>>,
) -> impl IntoElement {
    PickerPopover {
        id,
        popover: Some(popover),
        picker,
    }
}

struct PickerPopover {
    id: ElementId,
    popover: Option<Popover>,
    picker: Option<Entity<ModelPicker>>,
}

struct Placement {
    anchor: Anchor,
    available_height: Pixels,
}

impl Placement {
    fn new(viewport_height: Pixels, trigger: Range<Pixels>) -> Self {
        let limit = (viewport_height - INSET * 2.).max(px(0.));
        let above = (trigger.start - GAP - INSET).clamp(px(0.), limit);
        let below = (viewport_height - INSET - trigger.end - GAP).clamp(px(0.), limit);
        let prefer_below = below >= PREFERRED_BELOW_HEIGHT || below >= above;
        if prefer_below {
            return Self {
                anchor: Anchor::TopCenter,
                available_height: below,
            };
        }
        Self {
            anchor: Anchor::BottomCenter,
            available_height: above,
        }
    }
}

fn position(
    popover: Popover,
    picker: &Entity<ModelPicker>,
    trigger: Option<Bounds<Pixels>>,
    window: &Window,
    cx: &mut App,
) -> Popover {
    let viewport = window.viewport_size();
    let boundary = Bounds::new(Point::default(), viewport).inset(INSET);
    let placement =
        trigger.map(|bounds| Placement::new(viewport.height, bounds.top()..bounds.bottom()));
    let width = picker.update(cx, |picker, _| {
        picker.available_height = placement.as_ref().map(|p| p.available_height);
        picker.width.min(boundary.size.width).max(px(1.))
    });

    popover
        .offset(tip_gap(window.rem_size()))
        .anchor(placement.map_or(Anchor::TopCenter, |p| p.anchor))
        .boundary(boundary)
        .w(width)
        .track_focus(&picker.focus_handle(cx))
        .child(picker.clone())
}

fn tip_gap(rem: Pixels) -> Pixels {
    let arrow_depth = rem * 0.375;
    (GAP - arrow_depth).max(px(0.))
}

type TriggerBounds = Entity<Cell<Option<Bounds<Pixels>>>>;

impl Element for PickerPopover {
    type RequestLayoutState = (AnyElement, TriggerBounds);
    type PrepaintState = ();

    fn id(&self) -> Option<ElementId> {
        None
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
    ) -> (LayoutId, Self::RequestLayoutState) {
        let trigger: TriggerBounds =
            window.use_keyed_state((self.id.clone(), "trigger"), cx, |_, _| Cell::new(None));
        let mut element = self
            .popover
            .take()
            .unwrap()
            .when_some(self.picker.as_ref(), |popover, picker| {
                position(popover, picker, trigger.read(cx).get(), window, cx)
            })
            .into_any_element();
        (element.request_layout(window, cx), (element, trigger))
    }

    fn prepaint(
        &mut self,
        _: Option<&GlobalElementId>,
        _: Option<&InspectorElementId>,
        bounds: Bounds<Pixels>,
        (element, trigger): &mut Self::RequestLayoutState,
        window: &mut Window,
        cx: &mut App,
    ) {
        let previous = trigger.read(cx).replace(Some(bounds));
        let moved = previous
            .is_some_and(|old| old.top() != bounds.top() || old.bottom() != bounds.bottom());
        if self.picker.is_some() && moved {
            window.request_animation_frame();
        }
        element.prepaint(window, cx);
    }

    fn paint(
        &mut self,
        _: Option<&GlobalElementId>,
        _: Option<&InspectorElementId>,
        _: Bounds<Pixels>,
        (element, _): &mut Self::RequestLayoutState,
        _: &mut (),
        window: &mut Window,
        cx: &mut App,
    ) {
        element.paint(window, cx);
        if let Some(picker) = &self.picker {
            picker.update(cx, |picker, _| picker.reveal_after_layout(window));
        }
    }
}
