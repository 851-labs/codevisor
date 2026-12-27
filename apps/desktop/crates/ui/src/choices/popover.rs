use std::{cell::Cell, ops::Range};

use gpui::{
    Anchor, AnyElement, App, Bounds, Element, ElementId, Entity, Focusable, GlobalElementId,
    InspectorElementId, LayoutId, Pixels, Point, Window, prelude::*, px,
};
use gpui_component::popover::Popover;

pub trait PopupPicker: Render + Focusable {
    fn popup_width(&self, window: &Window, cx: &App) -> Pixels;

    fn popup_gap(&self) -> Pixels {
        GAP
    }

    fn popup_height(&self, _cx: &App) -> Option<Pixels> {
        None
    }

    fn constrain_height(&mut self, _height: Option<Pixels>) {}

    fn reveal_after_layout(&mut self, _window: &Window) {}
}

#[cfg(test)]
mod tests;

const GAP: Pixels = px(12.);
const INSET: Pixels = px(8.);
const PREFERRED_BELOW_HEIGHT: Pixels = px(340.);

pub fn anchored<P: PopupPicker>(
    id: ElementId,
    popover: Popover,
    picker: Option<Entity<P>>,
) -> impl IntoElement {
    PickerPopover {
        id,
        popover: Some(popover),
        picker,
    }
}

struct PickerPopover<P: PopupPicker> {
    id: ElementId,
    popover: Option<Popover>,
    picker: Option<Entity<P>>,
}

struct Placement {
    anchor: Anchor,
    available_height: Pixels,
}

impl Placement {
    fn new(
        viewport_height: Pixels,
        trigger: Range<Pixels>,
        desired: Option<Pixels>,
        gap: Pixels,
    ) -> Self {
        let limit = (viewport_height - INSET * 2.).max(px(0.));
        let above = (trigger.start - gap - INSET).clamp(px(0.), limit);
        let below = (viewport_height - INSET - trigger.end - gap).clamp(px(0.), limit);
        let threshold = desired
            .unwrap_or(PREFERRED_BELOW_HEIGHT)
            .min(PREFERRED_BELOW_HEIGHT);
        let prefer_below = below >= threshold || below >= above;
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

fn position<P: PopupPicker>(
    popover: Popover,
    picker: &Entity<P>,
    trigger: Option<Bounds<Pixels>>,
    window: &Window,
    cx: &mut App,
) -> Popover {
    let viewport = window.viewport_size();
    let boundary = Bounds::new(Point::default(), viewport).inset(INSET);
    let height = picker.read(cx).popup_height(cx);
    let gap = picker.read(cx).popup_gap();
    let placement = trigger
        .map(|bounds| Placement::new(viewport.height, bounds.top()..bounds.bottom(), height, gap));
    let available = placement.as_ref().map(|p| p.available_height);
    let width = picker.update(cx, |picker, cx| {
        picker.constrain_height(available);
        picker
            .popup_width(window, cx)
            .min(boundary.size.width)
            .max(px(1.))
    });

    popover
        .offset(tip_gap(window.rem_size(), gap))
        .anchor(placement.map_or(Anchor::TopCenter, |p| p.anchor))
        .boundary(boundary)
        .w(width)
        .when_some(height, |view, height| {
            view.h(height
                .min(available.unwrap_or(boundary.size.height))
                .max(px(1.)))
        })
        .track_focus(&picker.focus_handle(cx))
        .child(picker.clone())
}

fn tip_gap(rem: Pixels, gap: Pixels) -> Pixels {
    let arrow_depth = rem * 0.375;
    (gap - arrow_depth).max(px(0.))
}

type TriggerBounds = Entity<Cell<Option<Bounds<Pixels>>>>;

impl<P: PopupPicker> Element for PickerPopover<P> {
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
        let moved =
            previous.is_none_or(|old| old.top() != bounds.top() || old.bottom() != bounds.bottom());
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
