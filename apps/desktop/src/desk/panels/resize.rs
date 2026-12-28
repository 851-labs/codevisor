use super::{Column, Desk, Drag, Motion, Side, Side::*};
use gpui::{
    AnyElement, App, Context, DragMoveEvent, Empty, Entity, MouseButton, Pixels, WeakEntity,
    Window, prelude::*,
};

pub(in crate::desk) type Resize = WeakEntity<Gesture>;

impl Desk {
    pub(in crate::desk) fn resize_handle(
        &self,
        side: Side,
        window: &Window,
        cx: &Context<Self>,
    ) -> AnyElement {
        let Some(column) = self.resize_target(side, window, cx) else {
            return Empty.into_any_element();
        };
        Grip {
            owner: cx.entity(),
            column,
            width: side.width(&self.state),
        }
        .into_any_element()
    }

    pub(in crate::desk) fn resize_column(
        &mut self,
        event: &DragMoveEvent<Resize>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(gesture) = event.drag(cx).upgrade() else {
            cx.stop_active_drag(window);
            return;
        };
        if gesture.read(cx).owner.entity_id() != cx.entity_id() {
            return;
        }
        if !event.event.dragging()
            || self.move_column(&gesture, event.event.position.x, window, cx) == Motion::Interrupted
        {
            cx.stop_active_drag(window);
        }
    }

    fn resize_target(&self, side: Side, window: &Window, cx: &Context<Self>) -> Option<Column> {
        if !self.panels_available()
            || !self.panels.can_resize(side, &self.state)
            || self.profile.read(cx).reset_pending()
        {
            return None;
        }
        let view = match side {
            Sidebar => self
                .bots
                .as_ref()
                .map_or(cx.entity_id(), |b| b.sidebar.entity_id()),
            Inspector => self.inspector.as_ref()?.view.entity_id(),
        };
        Some(Column {
            side,
            profile: self.profile.entity_id(),
            view,
            limit: self
                .panels
                .limit(side, &self.state, window.viewport_size().width.into()),
        })
    }

    fn move_column(
        &mut self,
        gesture: &Entity<Gesture>,
        x: Pixels,
        window: &Window,
        cx: &mut Context<Self>,
    ) -> Motion {
        let target = self.resize_target(gesture.read(cx).drag.column.side, window, cx);
        let motion = gesture.update(cx, |g, _| g.drag.resize(target, &mut self.state, x));
        if motion == Motion::Resized {
            cx.notify();
        }
        motion
    }
}

#[derive(IntoElement)]
struct Grip {
    owner: Entity<Desk>,
    column: Column,
    width: f32,
}

impl RenderOnce for Grip {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let id = match self.column.side {
            Sidebar => "resize-sidebar",
            Inspector => "resize-inspector",
        };
        let gesture = window.use_keyed_state((id, self.column.view), cx, |_, cx| {
            cx.on_release(Gesture::finish).detach();
            Gesture {
                owner: self.owner,
                drag: Drag::new(self.column),
            }
        });
        let source = gesture.downgrade();
        self.column
            .side
            .grip(self.width.min(f32::from(self.column.limit)))
            .id(id)
            .on_mouse_down(MouseButton::Left, move |event, window, cx| {
                window.prevent_default();
                if !cx.has_active_drag() && !window.has_active_prompt() {
                    gesture.update(cx, |g, _| {
                        g.drag.column = self.column;
                        g.drag.press(self.width, event.position.x);
                    });
                }
            })
            .on_drag(source, |source, _, window, cx| {
                Gesture::start(source, window, cx)
            })
    }
}

pub(in crate::desk) struct Gesture {
    owner: Entity<Desk>,
    drag: Drag,
}

impl Gesture {
    fn start(source: &Resize, window: &mut Window, cx: &mut App) -> Entity<Empty> {
        if let Some(gesture) = source.upgrade() {
            let owner = gesture.read(cx).owner.clone();
            owner.update(cx, |desk, cx| {
                desk.move_column(&gesture, window.mouse_position().x, window, cx);
            });
        }

        let source = source.clone();
        cx.new(|cx| {
            let activation = cx.observe_window_activation(window, |_, window, cx| {
                if !window.is_window_active() {
                    cx.stop_active_drag(window);
                }
            });
            cx.on_release(move |_, cx| {
                drop(activation);
                let _ = source.update(cx, |gesture, cx| gesture.finish(cx));
            })
            .detach();
            Empty
        })
    }

    fn finish(&mut self, cx: &mut App) {
        if self.drag.press.is_none() {
            return;
        }
        self.owner.update(cx, |desk, cx| {
            let profile = desk.profile.read(cx);
            let saved = profile.preferences.servers.get(&desk.owner.state_key());
            if self
                .drag
                .finish(desk.profile.entity_id(), &desk.state, saved)
                && !profile.reset_pending()
            {
                desk.save(cx);
            }
        });
    }
}
