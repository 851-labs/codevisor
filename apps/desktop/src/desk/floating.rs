use super::{Desk, commands::Command, panes::Content};
use crate::{
    controls::tool,
    layout::floating::{Frame, Handle, Size},
};
use desktop_ui::{column, row};
use gpui::{
    AnyElement, Context, CursorStyle, Div, DragMoveEvent, EntityId, FontWeight, MouseButton,
    MouseUpEvent, Pixels, Point, Render, Role, Stateful, Window, div, prelude::*, px,
};
use gpui_component::ActiveTheme;
use gpui_kit_assets::IconName;

#[derive(Default)]
pub(super) struct Positioning {
    pub(super) area: Size,
    active: Option<Adjustment>,
    press: Point<Pixels>,
}

struct Adjustment {
    workspace: String,
    pane: String,
    frame: Frame,
    moving: bool,
}

#[derive(Clone)]
struct Drag {
    owner: EntityId,
    workspace: String,
    pane: String,
    handle: Handle,
    frame: Frame,
}

impl Render for Drag {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        gpui::Empty
    }
}

impl Drag {
    fn surface(&self, handle: Handle) -> Stateful<Div> {
        let mut drag = self.clone();
        drag.handle = handle;
        div()
            .id(format!("float-{}-{}-{}", drag.pane, handle.0, handle.1))
            .on_drag(drag, |drag, _, _, cx| cx.new(|_| drag.clone()))
    }

    fn grips<'a>(&'a self, cx: &'a Context<Desk>) -> impl Iterator<Item = Stateful<Div>> + 'a {
        use CursorStyle::*;
        [
            (Handle(-1, 0), ResizeLeftRight),
            (Handle(1, 0), ResizeLeftRight),
            (Handle(0, -1), ResizeUpDown),
            (Handle(0, 1), ResizeUpDown),
            (Handle(-1, -1), ResizeUpLeftDownRight),
            (Handle(-1, 1), ResizeUpRightDownLeft),
            (Handle(1, -1), ResizeUpRightDownLeft),
            (Handle(1, 1), ResizeUpLeftDownRight),
        ]
        .into_iter()
        .map(|(handle @ Handle(x, y), cursor)| {
            let width = if x != 0 && y != 0 { 12. } else { 5. };
            self.surface(handle)
                .on_mouse_down(MouseButton::Left, cx.listener(Desk::record_press))
                .absolute()
                .cursor(cursor)
                .occlude()
                .when(x == 0, |s| s.left_0().right_0())
                .when(x != 0, |s| s.w(px(width)))
                .when(x < 0, |s| s.left_0())
                .when(x > 0, |s| s.right_0())
                .when(y == 0, |s| s.top_0().bottom_0())
                .when(y != 0, |s| s.h(px(width)))
                .when(y < 0, |s| s.top_0())
                .when(y > 0, |s| s.bottom_0())
        })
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
                .active
                .as_ref()
                .filter(|drag| drag.workspace == workspace && drag.pane == card.pane)
                .map(|drag| drag.frame)
                .or(card.frame)
                .unwrap_or_else(|| Frame::initial(index, area))
                .clamp(area);
            self.card(
                Drag {
                    owner: cx.entity_id(),
                    workspace: workspace.into(),
                    pane: card.pane.clone(),
                    handle: Handle::MOVE,
                    frame,
                },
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

    fn card(&self, drag: Drag, cx: &mut Context<Self>) -> Option<Stateful<Div>> {
        let id = drag.pane.clone();
        let pane = self.nav.pane(&id)?;
        let title = self.pane_title(pane).to_owned();
        let frame = drag.frame;
        let focused = self.current().is_some_and(|p| p.id == id);
        let move_handle = drag
            .surface(Handle::MOVE)
            .flex_1()
            .min_w_0()
            .h_full()
            .flex()
            .items_center()
            .gap(px(7.))
            .cursor_grab()
            .aria_label(format!("Move {title}"))
            .text_color(cx.theme().muted_foreground)
            .child(self.pane_icon(pane, 14., cx))
            .child(
                div()
                    .min_w_0()
                    .truncate()
                    .text_size(px(12.))
                    .font_weight(FontWeight::MEDIUM)
                    .text_color(cx.theme().foreground)
                    .child(title.clone()),
            );
        let controls = match self.views.get(&id) {
            Some(Content::File(_, file)) => file.update(cx, |file, cx| file.controls(cx)),
            _ => None,
        };
        let header = row()
            .w_full()
            .h(px(40.))
            .flex_none()
            .px(px(8.))
            .gap(px(6.))
            .border_b_1()
            .border_color(cx.theme().border)
            .child(move_handle)
            .children(controls)
            .child(self.pane_actions(&id, cx))
            .child(
                tool(
                    format!("float-close-{id}"),
                    "Close floating pane",
                    IconName::X,
                    cx,
                )
                .on_click(cx.listener({
                    let target = id.clone();
                    move |this, _, window, cx| {
                        cx.stop_propagation();
                        if this
                            .layout()
                            .is_some_and(|l| l.cards().any(|c| c.pane == target))
                        {
                            this.select_pane(&target, window, cx);
                            this.perform(Command::Close, window, cx);
                        }
                    }
                })),
            );
        let name = id.clone();
        Some(
            column()
                .id(format!("floating-{id}"))
                .aria_label(format!("Floating {title}"))
                .role(Role::Group)
                .absolute()
                .left(px(frame.x))
                .top(px(frame.y))
                .w(px(frame.width))
                .h(px(frame.height))
                .rounded(px(14.))
                .shadow_lg()
                .bg(cx.theme().background)
                .border_1()
                .border_color(if focused {
                    cx.theme().foreground.opacity(0.22)
                } else {
                    cx.theme().border
                })
                .occlude()
                .overflow_hidden()
                .capture_any_mouse_down(cx.listener({
                    let name = name.clone();
                    move |this, mouse: &gpui::MouseDownEvent, window, cx| {
                        if mouse.button == MouseButton::Right
                            && this.current().is_none_or(|p| p.id != name)
                        {
                            this.select_pane(&name, window, cx);
                        }
                    }
                }))
                .on_mouse_down(
                    MouseButton::Left,
                    cx.listener(move |this, mouse: &gpui::MouseDownEvent, window, cx| {
                        this.record_press(mouse, window, cx);
                        if this.current().is_none_or(|p| p.id != name) {
                            this.select_pane(&name, window, cx);
                        }
                        cx.stop_propagation();
                    }),
                )
                .child(header)
                .child(
                    div()
                        .flex_1()
                        .min_h_0()
                        .w_full()
                        .overflow_hidden()
                        .child(self.leaf(&id, false, cx)),
                )
                .children(drag.grips(cx)),
        )
    }

    fn record_press(
        &mut self,
        mouse: &gpui::MouseDownEvent,
        _: &mut Window,
        _: &mut Context<Self>,
    ) {
        self.floats.press = mouse.position;
    }

    fn move_card(&mut self, event: &DragMoveEvent<Drag>, _: &mut Window, cx: &mut Context<Self>) {
        let drag = event.drag(cx);
        if drag.owner != cx.entity_id() || self.state.selected.as_ref() != Some(&drag.workspace) {
            return;
        }
        let delta = event.event.position - self.floats.press;
        let frame = drag.frame.drag(
            drag.handle,
            delta.x.into(),
            delta.y.into(),
            self.floats.area,
        );
        self.floats.active = Some(Adjustment {
            workspace: drag.workspace.clone(),
            pane: drag.pane.clone(),
            frame,
            moving: drag.handle == Handle::MOVE,
        });
        cx.notify();
    }

    fn end_drag(&mut self, _: &MouseUpEvent, _: &mut Window, cx: &mut Context<Self>) {
        self.finish_drag(cx);
    }

    pub(super) fn finish_interrupted_drag(&mut self, cx: &mut Context<Self>) {
        if !cx.has_active_drag() {
            self.finish_drag(cx);
        }
        if self
            .layout()
            .is_some_and(|l| l.cards().any(|card| card.frame.is_none()))
        {
            self.place_new_cards(cx);
        }
    }

    fn finish_drag(&mut self, cx: &mut Context<Self>) {
        let Some(mut drag) = self.floats.active.take() else {
            return;
        };
        if drag.moving {
            drag.frame = drag.frame.snap(self.floats.area);
        }
        if let Some(layout) = self.state.layouts.get_mut(&drag.workspace)
            && layout.place(&drag.pane, drag.frame)
        {
            self.save(cx);
        }
        cx.notify();
    }
}
