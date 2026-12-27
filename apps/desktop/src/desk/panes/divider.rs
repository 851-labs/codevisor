use super::Desk;
use crate::{
    layout::{DIVIDER, Direction, Tree, floating::Size},
    profile::ServerState,
};
use desktop_ui::{column, row};
use gpui::{
    AccessibleAction, AnyElement, App, Context, DefiniteLength, Div, DragMoveEvent, ElementId,
    Empty, Entity, MouseButton, Pixels, Point, Role, WeakEntity, Window, div, prelude::*, px,
    relative,
};
use gpui_component::ActiveTheme;

const GRIP_WIDTH: f32 = 13.;
const STEP: f32 = 16.;
const REACH: f32 = (GRIP_WIDTH - DIVIDER) / 2.;

impl Desk {
    pub(in crate::desk) fn tree(
        &self,
        tree: &Tree,
        area: Size,
        headers: bool,
        cx: &Context<Self>,
    ) -> AnyElement {
        let Tree::Split {
            direction,
            ratio,
            first,
            second,
        } = tree
        else {
            let id = tree.first();
            let leaf = self.leaf(id, headers, cx);
            return if headers || self.layout().is_some_and(|l| l.cards().next().is_some()) {
                self.observe_pane_focus(id, leaf, false, cx)
            } else {
                leaf
            };
        };

        let (leading, trailing) = tree.split_sizes(area);
        let measured = area.width > 0. && area.height > 0.;
        let offset = direction.length(leading);
        let extent = if measured {
            px(offset).into()
        } else {
            relative(*ratio)
        };
        let panes = split(
            *direction,
            extent,
            self.tree(first, leading, true, cx),
            self.tree(second, trailing, true, cx),
            cx,
        );

        let Some(workspace) = self.state.selected.as_ref().filter(|_| measured) else {
            return panes.into_any_element();
        };
        panes
            .child(Grip {
                owner: cx.entity(),
                divider: Divider {
                    workspace: workspace.clone(),
                    before: first.first().into(),
                    after: second.first().into(),
                    direction: *direction,
                },
                offset,
                length: direction.length(area),
            })
            .into_any_element()
    }
}

fn split(
    direction: Direction,
    extent: DefiniteLength,
    first: AnyElement,
    second: AnyElement,
    cx: &App,
) -> Div {
    let parent = if direction.horizontal() {
        row()
    } else {
        column()
    };
    parent
        .relative()
        .size_full()
        .min_w_0()
        .min_h_0()
        .overflow_hidden()
        .child(track(direction, extent).overflow_hidden().child(first))
        .child(line(direction).bg(cx.theme().border))
        .child(
            div()
                .flex_1()
                .min_w_0()
                .min_h_0()
                .size_full()
                .overflow_hidden()
                .child(second),
        )
}

fn line(direction: Direction) -> Div {
    track(direction, px(DIVIDER).into())
}

fn track(direction: Direction, length: DefiniteLength) -> Div {
    let track = div().flex_none();
    if direction.horizontal() {
        track.w(length).h_full()
    } else {
        track.h(length).w_full()
    }
}

#[derive(IntoElement)]
struct Grip {
    owner: Entity<Desk>,
    divider: Divider,
    offset: f32,
    length: f32,
}

impl RenderOnce for Grip {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let id = ElementId::from(format!("divider-{}", self.divider.after));
        let handle = hit_area(self.divider.direction, self.offset).id(id.clone());
        let length = self.length;
        let key = self.divider.key(id);
        let gesture = window.use_keyed_state(key, cx, |_, cx| {
            cx.on_release(Gesture::finish).detach();
            Gesture {
                owner: self.owner,
                drag: Drag::Idle,
            }
        });
        let press = gesture.clone();
        let label = if self.divider.direction.horizontal() {
            "Column divider"
        } else {
            "Row divider"
        };
        let mut handle = handle
            .role(Role::Splitter)
            .aria_label(label)
            .aria_value(format!(
                "{:.0}%",
                (self.offset * 100.0 / (length - DIVIDER).max(1.)).clamp(0., 100.)
            ));
        for (action, movement) in [
            (AccessibleAction::Decrement, -STEP),
            (AccessibleAction::Increment, STEP),
        ] {
            let gesture = gesture.clone();
            let divider = self.divider.clone();
            let offset = self.offset;
            handle = handle.on_a11y_action(action, move |_, window, cx| {
                if window.has_active_prompt() || cx.has_active_drag() {
                    return;
                }
                gesture.update(cx, |gesture, cx| {
                    gesture.owner.update(cx, |desk, cx| {
                        if desk.modal_open()
                            || desk.panels.drawer.is_some()
                            || desk.profile.read(cx).reset_pending()
                        {
                            return;
                        }
                        if divider.apply(&mut desk.state, offset + movement, length) {
                            desk.save(cx);
                            cx.notify();
                        }
                    });
                });
            });
        }
        handle
            .on_mouse_down(MouseButton::Left, move |event, window, cx| {
                window.prevent_default();
                if cx.has_active_drag() {
                    return;
                }
                press.update(cx, |gesture, _| {
                    gesture.drag = self.divider.press(self.offset, event.position);
                });
            })
            .on_drag(gesture.downgrade(), move |source, _, window, cx| {
                Gesture::start(source, length, window, cx)
            })
            .on_drag_move(
                move |event: &DragMoveEvent<WeakEntity<Gesture>>, window, cx| {
                    if event.drag(cx) != &gesture {
                        return;
                    }
                    if !event.event.dragging() {
                        cx.stop_active_drag(window);
                        return;
                    }
                    gesture.update(cx, |gesture, cx| {
                        gesture.resize(event.event.position, length, cx)
                    });
                },
            )
    }
}

fn hit_area(direction: Direction, offset: f32) -> Div {
    let start = px(offset - REACH);
    let grip = track(direction, px(GRIP_WIDTH).into()).absolute().occlude();
    if direction.horizontal() {
        grip.left(start).top_0().cursor_col_resize()
    } else {
        grip.top(start).left_0().cursor_row_resize()
    }
}

struct Gesture {
    owner: Entity<Desk>,
    drag: Drag,
}

impl Gesture {
    fn start(
        source: &WeakEntity<Self>,
        length: f32,
        window: &mut Window,
        cx: &mut App,
    ) -> Entity<Empty> {
        let _ = source.update(cx, |gesture, cx| {
            gesture.resize(window.mouse_position(), length, cx);
        });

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

    fn resize(&mut self, position: Point<Pixels>, length: f32, cx: &mut App) {
        self.owner.update(cx, |desk, cx| {
            if self.drag.resize(&mut desk.state, position, length) {
                cx.notify();
            }
        });
    }

    fn finish(&mut self, cx: &mut App) {
        if !self.drag.finish() {
            return;
        }
        self.owner.update(cx, |desk, cx| {
            if !desk.profile.read(cx).reset_pending() {
                desk.save(cx);
            }
        });
    }
}

#[derive(Clone)]
struct Divider {
    workspace: String,
    before: String,
    after: String,
    direction: Direction,
}

#[derive(Default)]
enum Drag {
    #[default]
    Idle,
    Pressed {
        divider: Divider,
        offset: f32,
        press: Point<Pixels>,
        changed: bool,
    },
}

impl Divider {
    fn apply(&self, state: &mut ServerState, offset: f32, length: f32) -> bool {
        if state.selected.as_ref() != Some(&self.workspace) {
            return false;
        }
        let Some(layout) = state.layouts.get_mut(&self.workspace) else {
            return false;
        };
        layout.resize_at(&self.before, &self.after, offset, length)
    }

    fn key(&self, id: ElementId) -> ElementId {
        let pair = ElementId::from((id, self.before.clone()));
        let workspace = ElementId::from((pair, self.workspace.clone()));
        let axis = if self.direction.horizontal() {
            "columns"
        } else {
            "rows"
        };
        (workspace, axis).into()
    }

    fn press(&self, offset: f32, press: Point<Pixels>) -> Drag {
        Drag::Pressed {
            divider: self.clone(),
            offset,
            press,
            changed: false,
        }
    }
}

impl Drag {
    fn resize(&mut self, state: &mut ServerState, position: Point<Pixels>, length: f32) -> bool {
        let Self::Pressed {
            divider,
            offset,
            press,
            changed,
        } = self
        else {
            return false;
        };
        let delta = position - *press;
        let movement = if divider.direction.horizontal() {
            delta.x
        } else {
            delta.y
        };
        let target = *offset + f32::from(movement);
        let resized = divider.apply(state, target, length);
        *changed |= resized;
        resized
    }

    fn finish(&mut self) -> bool {
        matches!(std::mem::take(self), Self::Pressed { changed: true, .. })
    }
}

#[cfg(test)]
mod tests;
