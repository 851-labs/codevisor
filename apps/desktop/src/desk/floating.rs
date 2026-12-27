mod card;
#[cfg(test)]
mod tests;

use super::Desk;
use crate::layout::{
    Layout,
    floating::{Frame, Handle, Size},
};
use gpui::{
    AnyElement, Context, DragMoveEvent, EntityId, MouseButton, MouseUpEvent, Pixels, Point, Window,
    div, prelude::*,
};

#[derive(Default)]
pub(super) struct Positioning {
    pub(super) area: Size,
    active: Option<Adjustment>,
}

#[derive(Clone, PartialEq)]
struct Drag {
    owner: EntityId,
    workspace: String,
    pane: String,
    handle: Handle,
}

struct Adjustment {
    drag: Drag,
    start: Frame,
    press: Point<Pixels>,
    live: Option<Frame>,
}

struct Placement {
    workspace: String,
    pane: String,
    frame: Frame,
}

impl Positioning {
    fn retain_mounted(&mut self, workspace: Option<&str>, layout: Option<&Layout>) {
        if let Some(active) = &self.active
            && (workspace != Some(active.drag.workspace.as_str())
                || !layout.is_some_and(|l| l.cards().any(|c| c.pane == active.drag.pane)))
        {
            self.active = None;
        }
    }

    fn press(&mut self, drag: Drag, start: Frame, press: Point<Pixels>) {
        self.active = Some(Adjustment {
            drag,
            start,
            press,
            live: None,
        });
    }

    fn live_frame(&self, workspace: &str, pane: &str) -> Option<Frame> {
        let active = self.active.as_ref()?;
        if active.drag.workspace == workspace && active.drag.pane == pane {
            return active.live;
        }
        None
    }

    fn update(&mut self, drag: &Drag, position: Point<Pixels>) -> bool {
        let Some(active) = self.active.as_mut().filter(|a| a.drag == *drag) else {
            return false;
        };
        let frame = active.frame_at(position, self.area);
        if active.live == Some(frame) {
            return false;
        }
        active.live = Some(frame);
        true
    }

    fn finish(&mut self, release: Option<Point<Pixels>>) -> Option<Placement> {
        if release.is_none() && self.active.as_ref()?.live.is_none() {
            return None;
        }
        let active = self.active.take()?;
        let live = active.live?;
        let frame = match release {
            Some(position) => active.frame_at(position, self.area),
            None => live.clamp(self.area),
        };
        let frame = if active.drag.handle == Handle::MOVE {
            frame.snap(self.area)
        } else {
            frame
        };
        Some(Placement {
            workspace: active.drag.workspace,
            pane: active.drag.pane,
            frame,
        })
    }
}

impl Adjustment {
    fn frame_at(&self, position: Point<Pixels>, area: Size) -> Frame {
        let delta = position - self.press;
        self.start
            .drag(self.drag.handle, delta.x.into(), delta.y.into(), area)
    }
}

impl Placement {
    fn apply(&self, workspace: &str, layout: &mut Layout) -> bool {
        if self.workspace != workspace || !layout.cards().any(|card| card.pane == self.pane) {
            return false;
        }
        layout.place(&self.pane, self.frame)
    }
}

impl Desk {
    pub(super) fn pane_size(&self, id: &str) -> Option<Size> {
        self.layout()?.docked()?.leaf_size(id, self.floats.area)
    }

    pub(super) fn pane_size_before_open(&self, anchor: &str, opened: &str) -> Option<Size> {
        self.layout()?
            .docked()?
            .into_owned()
            .without(opened)?
            .leaf_size(anchor, self.floats.area)
    }

    pub(super) fn workspace_body(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let layout = self.layout()?;
        let tree = layout.docked()?;
        let area = self.floats.area;
        let container = self.tree(&tree, area, false, cx);
        let weak = cx.weak_entity();
        let workspace = self.state.selected.as_deref()?;
        let layer = div()
            .relative()
            .size_full()
            .overflow_hidden()
            .on_children_prepainted(move |bounds, window, _| {
                let Some(bounds) = bounds.first() else { return };
                let next = Size {
                    width: bounds.size.width.into(),
                    height: bounds.size.height.into(),
                };
                if area != next && next.width > 0. && next.height > 0. {
                    let weak = weak.clone();
                    let origin = bounds.origin;
                    window.on_next_frame(move |window, cx| {
                        let _ = weak.update(cx, |desk, cx| {
                            desk.floats.area = next;
                            if let Some(plan) = desk.split_drop.take()
                                && cx.has_active_drag()
                                && let Some(layout) = desk.layout()
                            {
                                let delta = window.mouse_position() - origin;
                                desk.split_drop =
                                    plan.resized(layout, next, [delta.x.into(), delta.y.into()]);
                            }
                            desk.place_new_cards(cx);
                            cx.notify();
                        });
                    });
                }
            })
            .child(div().size_full().child(container))
            .on_drag_move(cx.listener(Self::move_card))
            .on_mouse_up(MouseButton::Left, cx.listener(Self::end_drag))
            .on_mouse_up_out(MouseButton::Left, cx.listener(Self::end_drag));
        let cards = layout.cards().enumerate().filter_map(|(index, card)| {
            let frame = self
                .floats
                .live_frame(workspace, &card.pane)
                .or(card.frame)
                .unwrap_or_else(|| Frame::initial(index, area))
                .clamp(area);
            self.card(
                Drag {
                    owner: cx.entity_id(),
                    workspace: workspace.into(),
                    pane: card.pane.clone(),
                    handle: Handle::MOVE,
                },
                frame,
                cx,
            )
        });
        Some(layer.children(cards).into_any_element())
    }

    fn place_new_cards(&mut self, cx: &mut Context<Self>) {
        let size = self.floats.area;
        if !size.fits() {
            return;
        }
        let Some(layout) = self
            .state
            .selected
            .as_ref()
            .and_then(|id| self.state.layouts.get_mut(id))
        else {
            return;
        };
        let initial: Vec<_> = layout
            .cards()
            .enumerate()
            .filter(|(_, c)| c.frame.is_none())
            .map(|(i, c)| (c.pane.clone(), Frame::initial(i, size)))
            .collect();
        if initial.is_empty() {
            return;
        }
        for (id, frame) in initial {
            layout.place(&id, frame);
        }
        self.save(cx);
    }

    fn drag_to(&mut self, drag: &Drag, position: Point<Pixels>, cx: &Context<Self>) -> bool {
        drag.owner == cx.entity_id()
            && self.state.selected.as_ref() == Some(&drag.workspace)
            && self.floats.update(drag, position)
    }

    fn move_card(
        &mut self,
        event: &DragMoveEvent<Drag>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let drag = event.drag(cx);
        if drag.owner == cx.entity_id() && !event.event.dragging() {
            cx.stop_active_drag(window);
            self.finish_drag(None, cx);
            return;
        }
        if self.drag_to(drag, event.event.position, cx) {
            cx.notify();
        }
    }

    fn end_drag(&mut self, event: &MouseUpEvent, _: &mut Window, cx: &mut Context<Self>) {
        self.finish_drag(Some(event.position), cx);
    }

    pub(super) fn sync_card_drag(&mut self) {
        if self.floats.active.is_none() {
            return;
        }
        let workspace =
            self.state.selected.as_deref().filter(|id| {
                self.visible && !self.archived() && self.bot_pages.layout(id).is_none()
            });
        self.floats.retain_mounted(
            workspace,
            workspace.and_then(|id| self.state.layouts.get(id)),
        );
    }

    pub(super) fn finish_interrupted_drag(&mut self, cx: &mut Context<Self>) {
        self.sync_card_drag();
        if !cx.has_active_drag() {
            self.finish_drag(None, cx);
        }
        if self
            .layout()
            .is_some_and(|l| l.cards().any(|card| card.frame.is_none()))
        {
            self.place_new_cards(cx);
        }
    }

    fn finish_drag(&mut self, release: Option<Point<Pixels>>, cx: &mut Context<Self>) {
        self.sync_card_drag();
        let Some(placement) = self.floats.finish(release) else {
            return;
        };
        if let Some(workspace) = self.state.selected.as_ref()
            && let Some(layout) = self.state.layouts.get_mut(workspace)
            && placement.apply(workspace, layout)
        {
            self.save(cx);
        }
        cx.notify();
    }
}
