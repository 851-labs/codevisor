mod layout;
mod movement;
mod session;
pub(crate) use session::{Dismissal, Session};

use desktop_ui::{icon, row};
use gpui::{
    Bounds, Context, Div, DragMoveEvent, EntityId, IntoElement, MouseButton, Pixels, Window, div,
    prelude::*, px,
};
use gpui_component::{ActiveTheme, tooltip::Tooltip};
use gpui_kit_assets::IconName;
pub(crate) use layout::{Content, HEADER, Handle, Placement};

#[derive(Clone)]
struct Drag {
    pane: EntityId,
    handle: Handle,
    frame: Bounds<Pixels>,
    content: Content,
}

pub(crate) trait Floating: Sized + 'static {
    fn placement(&self) -> &Placement;
    fn placement_mut(&mut self) -> &mut Placement;
    fn content_size(&self) -> Content;

    fn pip_body(&self, content: impl IntoElement, cx: &Context<Self>) -> Div {
        let edge = |handle| {
            self.pip_handle(handle, cx)
                .w(px(6.))
                .h_full()
                .flex_none()
                .cursor_col_resize()
        };
        row()
            .flex_1()
            .min_h_0()
            .w_full()
            .child(edge(Handle::Resize(-1, 0)))
            .child(content)
            .child(edge(Handle::Resize(1, 0)))
    }

    fn pip_header(&self, content: Div, cx: &Context<Self>) -> Div {
        let header = row()
            .w_full()
            .h(px(HEADER))
            .px(px(4.))
            .flex_none()
            .text_color(cx.theme().muted_foreground)
            .on_mouse_down(
                MouseButton::Right,
                cx.listener(|pane, _, _, cx| {
                    let placement = pane.placement_mut();
                    placement.choosing = !placement.choosing;
                    cx.stop_propagation();
                    cx.notify();
                }),
            );
        if !self.placement().choosing {
            return header.child(content.w_full());
        }
        let mut menu = header
            .justify_center()
            .on_mouse_down_out(cx.listener(|pane, _, _, cx| {
                pane.placement_mut().choosing = false;
                cx.notify();
            }));
        for (label, glyph, left, bottom) in [
            ("Move to Top Left", IconName::ArrowUpLeft, true, false),
            ("Move to Top Right", IconName::ArrowUpRight, false, false),
            ("Move to Bottom Left", IconName::ArrowDownLeft, true, true),
            (
                "Move to Bottom Right",
                IconName::ArrowDownRight,
                false,
                true,
            ),
        ] {
            menu = menu.child(control(label, glyph, cx).on_click(cx.listener(
                move |pane, _, _, cx| {
                    pane.placement_mut().snap(left, bottom);
                    cx.notify();
                },
            )));
        }
        menu
    }

    fn pip_grip(&self, content: Div, cx: &Context<Self>) -> gpui::Stateful<Div> {
        self.pip_handle(Handle::Move, cx)
            .flex_1()
            .min_w_0()
            .h_full()
            .flex()
            .items_center()
            .justify_center()
            .cursor_grab()
            .px(px(6.))
            .tooltip(|window, cx| {
                Tooltip::new("Drag to move or right-click to choose a corner").build(window, cx)
            })
            .child(content)
    }

    fn pip_reset(&self, cx: &Context<Self>) -> gpui::Stateful<Div> {
        let button = control("Reset Size", IconName::Minimize2, cx);
        if !self.placement().custom_size(self.content_size()) {
            return button.invisible();
        }
        button.on_click(cx.listener(|pane, _, _, cx| {
            let content = pane.content_size();
            pane.placement_mut().reset_size(content);
            cx.notify();
        }))
    }

    fn pip_handle(&self, handle: Handle, cx: &Context<Self>) -> gpui::Stateful<Div> {
        let content = self.content_size();
        let value = Drag {
            pane: cx.entity_id(),
            handle,
            frame: self.placement().frame(content),
            content,
        };
        let id = match handle {
            Handle::Move => "move-pip".to_owned(),
            Handle::Resize(x, y) => format!("resize-pip-{x}-{y}"),
        };
        div()
            .id(id)
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(|pane, event: &gpui::MouseDownEvent, _, cx| {
                    pane.placement_mut().press(event.position);
                    cx.stop_propagation();
                }),
            )
            .on_drag(value, |_, _, _, cx| cx.new(|_| gpui::Empty))
    }

    fn pip_overlay(&self, card: Div, cx: &Context<Self>) -> Div {
        let frame = self.placement().frame(self.content_size());
        let previous = self.placement().area;
        let weak = cx.weak_entity();
        let container = div()
            .size_full()
            .relative()
            .overflow_hidden()
            .on_drag_move(cx.listener(|pane, event: &DragMoveEvent<Drag>, _, cx| {
                let drag = event.drag(cx);
                if drag.pane == cx.entity_id() {
                    pane.placement_mut().drag_to(
                        drag.content,
                        drag.handle,
                        drag.frame,
                        event.event.position,
                    );
                    cx.notify();
                }
            }))
            .on_mouse_up(MouseButton::Left, cx.listener(Self::end_move))
            .on_mouse_up_out(MouseButton::Left, cx.listener(Self::end_move))
            .child(
                card.absolute()
                    .left(frame.origin.x)
                    .top(frame.origin.y)
                    .w(frame.size.width)
                    .h(frame.size.height)
                    .occlude(),
            );
        div()
            .absolute()
            .inset_0()
            .p(px(12.))
            .on_children_prepainted(move |bounds, window, _| {
                let Some(area) = bounds.first().map(|b| b.size) else {
                    return;
                };
                if area != previous {
                    let weak = weak.clone();
                    window.on_next_frame(move |_, cx| {
                        let _ = weak.update(cx, |pane, cx| {
                            pane.placement_mut().area = area;
                            cx.notify();
                        });
                    });
                }
            })
            .child(container)
    }

    fn end_move(&mut self, _: &gpui::MouseUpEvent, _: &mut Window, cx: &mut Context<Self>) {
        if self.placement_mut().release() {
            cx.notify();
        }
    }
}

pub(crate) fn control<T: 'static>(
    label: &'static str,
    glyph: IconName,
    cx: &Context<T>,
) -> gpui::Stateful<Div> {
    let hover = cx.theme().foreground.opacity(0.08);
    row()
        .id(label)
        .role(gpui::Role::Button)
        .aria_label(label)
        .size(px(24.))
        .flex_none()
        .justify_center()
        .rounded_full()
        .cursor_pointer()
        .hover(move |d| d.bg(hover))
        .tooltip(move |window, cx| Tooltip::new(label).build(window, cx))
        .child(icon(glyph, 14.))
}
