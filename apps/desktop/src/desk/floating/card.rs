use super::{Desk, Drag, Frame, Handle};
use crate::desk::{commands::Command, panes::Content};
use desktop_browser::BrowserPane;
use desktop_ui::{Activate, column, keyboard_button, material, row, system_icon};
use gpui::{
    App, BoxShadow, Context, CursorStyle, Div, FontWeight, MouseButton, MouseDownEvent, Pixels,
    Role, Stateful, Window, black, div, prelude::*, px,
};
use gpui_component::{ActiveTheme, tooltip::Tooltip};
use gpui_kit_assets::IconName;

const RADIUS: Pixels = px(12.);
const HEADER_HEIGHT: Pixels = px(40.);
const HEADER_SPACING: Pixels = px(6.);
const CONTROL_SIZE: Pixels = px(28.);
const MIN_DRAG_WIDTH: Pixels = px(28.);
const ACTION_WIDTH: Pixels = px(32.);

impl Desk {
    pub(super) fn card(
        &self,
        drag: Drag,
        frame: Frame,
        cx: &Context<Self>,
    ) -> Option<gpui::AnyElement> {
        let id = &drag.pane;
        let title = self.pane_title(self.nav.pane(id)?);
        let target = drag.clone();
        let card = column()
            .id(format!("floating-{id}"))
            .role(Role::Group)
            .aria_label(format!("Floating {title}"))
            .absolute()
            .left(px(frame.x))
            .top(px(frame.y))
            .w(px(frame.width))
            .h(px(frame.height))
            .rounded(RADIUS)
            .shadow(vec![
                BoxShadow::new(px(0.), px(4.), black().opacity(0.14)).blur_radius(px(9.)),
            ])
            .bg(cx.theme().background)
            .occlude()
            .overflow_hidden()
            .capture_any_mouse_down(
                cx.listener(move |desk, mouse: &MouseDownEvent, window, cx| {
                    if matches!(mouse.button, MouseButton::Left | MouseButton::Right) {
                        target.activate(desk, window, cx);
                    }
                }),
            )
            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation());

        let content = div()
            .flex_1()
            .min_h_0()
            .w_full()
            .overflow_hidden()
            .child(self.leaf(id, false, cx));
        let border = div()
            .absolute()
            .inset_0()
            .rounded(RADIUS)
            .border_1()
            .border_color(material::label(cx).opacity(if cx.theme().is_dark() {
                0.195
            } else {
                0.11
            }));
        let card = card
            .child(self.card_header(&drag, frame, title, cx))
            .child(content)
            .child(border)
            .children(drag.grips(frame, cx));
        Some(self.observe_pane_focus(id, card.into_any_element(), true, cx))
    }

    fn card_header(&self, drag: &Drag, frame: Frame, title: &str, cx: &Context<Self>) -> Div {
        let preview = match self.views.get(&drag.pane) {
            Some(Content::File(_, file)) => file.read(cx).preview_control(cx),
            _ => None,
        };
        let browser = match self.views.get(&drag.pane) {
            Some(Content::Browser(_, browser)) => {
                let reserved = MIN_DRAG_WIDTH + ACTION_WIDTH * 2. + HEADER_SPACING * 6.;
                BrowserPane::floating_controls(browser, frame.width - f32::from(reserved), cx)
            }
            _ => None,
        };
        let divider = div()
            .absolute()
            .bottom_0()
            .left_0()
            .right_0()
            .h(px(1.))
            .bg(cx.theme().border);
        row()
            .relative()
            .w_full()
            .h(HEADER_HEIGHT)
            .flex_none()
            .px(HEADER_SPACING)
            .gap(HEADER_SPACING)
            .rounded_t(RADIUS)
            .bg(cx.theme().background)
            .map(|bar| match browser {
                Some(controls) => bar
                    .child(controls.leading)
                    .child(controls.address)
                    .child(drag.drag_area(frame, title, cx)),
                None => bar.child(drag.title(frame, title, cx)),
            })
            .children(preview.map(|toggle| control_group(toggle, cx)))
            .child(control_group(self.pane_actions(&drag.pane, cx), cx))
            .child(control_group(drag.close_button(title, cx), cx))
            .child(divider)
    }
}

fn control_group(control: impl IntoElement, cx: &App) -> Div {
    row()
        .relative()
        .flex_none()
        .justify_center()
        .px(px(2.))
        .min_w(ACTION_WIDTH)
        .min_h(CONTROL_SIZE)
        .child(material::toolbar_plate(cx.theme().background, cx).m(px(0.)))
        .child(control)
}

impl Drag {
    fn drag_area(&self, frame: Frame, title: &str, cx: &Context<Desk>) -> Stateful<Div> {
        self.surface(Handle::MOVE, frame, cx)
            .flex_1()
            .min_w(MIN_DRAG_WIDTH)
            .h_full()
            .flex()
            .items_center()
            .cursor_grab()
            .aria_label(format!("Move {title}"))
    }

    fn title(&self, frame: Frame, title: &str, cx: &Context<Desk>) -> Stateful<Div> {
        self.drag_area(frame, title, cx).pl(HEADER_SPACING).child(
            div()
                .min_w_0()
                .truncate()
                .text_size(px(11.5))
                .line_height(px(14.))
                .font_weight(FontWeight::MEDIUM)
                .text_color(material::label(cx))
                .child(title.to_owned()),
        )
    }

    fn close_button(&self, title: &str, cx: &Context<Desk>) -> Stateful<Div> {
        let target = self.clone();
        row()
            .id(format!("float-close-{}", self.pane))
            .role(Role::Button)
            .aria_label(format!("Close {title}"))
            .tooltip(|window, cx| Tooltip::new("Close").build(window, cx))
            .map(|button| keyboard_button(button, cx))
            .cursor_pointer()
            .justify_center()
            .size(CONTROL_SIZE)
            .rounded_full()
            .hover(|s| s.bg(material::label(cx).opacity(0.08)))
            .active(|s| s.bg(material::label(cx).opacity(0.16)))
            .child(
                system_icon("xmark", IconName::X, 14)
                    .points(12)
                    .weight(FontWeight::SEMIBOLD)
                    .color(material::label(cx)),
            )
            .on_activate(cx.listener(move |desk, _, window, cx| {
                cx.stop_propagation();
                if target.activate(desk, window, cx) {
                    desk.perform(Command::Close, window, cx);
                }
            }))
    }

    fn activate(&self, desk: &mut Desk, window: &mut Window, cx: &mut Context<Desk>) -> bool {
        if desk.state.selected.as_ref() != Some(&self.workspace)
            || desk.modal_open()
            || desk.archived()
            || !desk
                .layout()
                .is_some_and(|l| l.cards().any(|c| c.pane == self.pane))
        {
            return false;
        }
        if desk.current().is_none_or(|pane| pane.id != self.pane) {
            desk.select_pane(&self.pane, window, cx);
        }
        desk.current().is_some_and(|pane| pane.id == self.pane)
    }

    fn surface(&self, handle: Handle, frame: Frame, cx: &Context<Desk>) -> Stateful<Div> {
        let drag = Self {
            handle,
            ..self.clone()
        };
        let press = drag.clone();
        let owner = cx.weak_entity();
        div()
            .id(format!("float-{}-{}-{}", self.pane, handle.0, handle.1))
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(move |desk, event: &MouseDownEvent, window, cx| {
                    window.prevent_default();
                    if !cx.has_active_drag() && press.activate(desk, window, cx) {
                        desk.floats.press(press.clone(), frame, event.position);
                    }
                }),
            )
            .on_drag(drag, move |drag, _, window, cx| {
                let _ = owner.update(cx, |desk, cx| {
                    if desk.drag_to(drag, window.mouse_position(), cx) {
                        cx.notify();
                    }
                });
                cx.new(|_| gpui::Empty)
            })
    }

    fn grips(&self, frame: Frame, cx: &Context<Desk>) -> impl Iterator<Item = Stateful<Div>> {
        frame.resize_grips().into_iter().map(move |(handle, zone)| {
            self.surface(handle, frame, cx)
                .absolute()
                .left(px(zone.x))
                .top(px(zone.y))
                .w(px(zone.width))
                .h(px(zone.height))
                .cursor(resize_cursor(handle))
                .occlude()
        })
    }
}

fn resize_cursor(handle: Handle) -> CursorStyle {
    match handle {
        Handle(0, _) => CursorStyle::ResizeUpDown,
        Handle(_, 0) => CursorStyle::ResizeLeftRight,
        Handle(x, y) if x == y => CursorStyle::ResizeUpLeftDownRight,
        _ => CursorStyle::ResizeUpRightDownLeft,
    }
}
