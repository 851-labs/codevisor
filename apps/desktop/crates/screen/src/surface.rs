use super::{
    ScreenPane,
    display::Viewport,
    input::{Input, crown, flags},
    session::Command,
};
use gpui::{prelude::*, *};
use gpui_component::ActiveTheme;
use serde_json::json;
use std::{cell::RefCell, rc::Rc};

impl ScreenPane {
    pub(super) fn surface(
        &self,
        window: &Window,
        cx: &mut Context<Self>,
    ) -> impl IntoElement + use<> {
        let bounds = Rc::new(RefCell::new(Viewport::default()));
        let drawn = bounds.clone();
        let hardware = self.accessible_hardware(window);
        let actions = hardware.clone();
        let device = self.device_canvas();
        let picture = self.view.picture.clone();
        let cursor = (!self.capture.granted).then(|| self.view.cursor.clone());
        let pointer = self.capture.granted && self.view.cursor.has_shape();
        let weak = cx.weak_entity();
        let entity = cx.entity();
        let focus = self.focus.clone();
        let dynamic = self.resolution.enabled && self.view.resizable && !self.switching_display();
        let canvas = canvas(
            move |area, window, cx| {
                *drawn.borrow_mut() = Viewport::new(area, device, picture.as_deref());
                if dynamic {
                    let _ = weak.update(cx, |pane, cx| {
                        pane.resize_to(area, window.scale_factor(), cx)
                    });
                }
                let target = pointer
                    .then(|| window.insert_hitbox(drawn.borrow().screen, HitboxBehavior::Normal));
                (picture, drawn, target)
            },
            move |area, (picture, drawn, target), window, cx| {
                let viewport = drawn.borrow();
                let pane = entity.read(cx);
                if pane.accepts_text(window) {
                    window.handle_input(
                        &focus,
                        ElementInputHandler::new(viewport.screen, entity.clone()),
                        cx,
                    );
                }
                viewport.paint(picture.as_deref(), window);
                if let Some(actions) = actions {
                    actions.listen(&entity, window);
                }
                if let Some(report) = &pane.view.painted
                    && let Some(pic) = &picture
                    && viewport.screen.size.width > px(0.)
                    && viewport.screen.size.height > px(0.)
                    && let Some(delivered) = pane.arrived.take()
                {
                    let _ = report.try_send(crate::metrics::Paint::new(
                        pic.timing,
                        delivered,
                        std::time::Instant::now(),
                    ));
                }
                if let (Some(cursor), Some(picture)) = (cursor, picture) {
                    cursor.paint(viewport.screen, picture.width, window);
                }
                drop(viewport);
                if let Some(target) = target {
                    Self::track_cursor(entity.clone(), target, window, cx);
                }
                window.on_mouse_event(move |event: &MouseMoveEvent, phase, window, cx| {
                    if phase.capture()
                        && !area.contains(&event.position)
                        && entity.read(cx).dragging()
                    {
                        entity.update(cx, |pane, cx| {
                            pane.pointer_moved(event, &drawn.borrow(), window, cx)
                        });
                        cx.stop_propagation();
                    }
                });
            },
        )
        .size_full();
        let down = bounds.clone();
        let motion = bounds.clone();
        let scroll = bounds.clone();
        let mut surface = div()
            .size_full()
            .relative()
            .child(canvas)
            .when(self.composition.active(), |s| {
                s.child(
                    div()
                        .absolute()
                        .left_3()
                        .bottom_3()
                        .max_w_full()
                        .rounded_md()
                        .px_2()
                        .py_1()
                        .bg(cx.theme().popover)
                        .shadow_sm()
                        .truncate()
                        .child(self.composition.display()),
                )
            })
            .id("screen-surface")
            .when(self.simulator, |s| {
                s.role(Role::Group)
                    .aria_label(format!("{} screen", self.title))
            })
            .when_some(hardware, |s, hardware| {
                let bounds = bounds.clone();
                s.a11y_synthetic_children(move |builder| {
                    if let Some(scene) = &bounds.borrow().device {
                        hardware.populate(scene, builder);
                    }
                })
            })
            .when_some(self.hardware_hint(), |s, label| {
                s.cursor_pointer().tooltip(move |w, cx| {
                    gpui_component::tooltip::Tooltip::new(label.clone()).build(w, cx)
                })
            })
            .on_hover(cx.listener(|pane, hovered: &bool, _, cx| {
                if !hovered {
                    pane.hover_hardware(None, cx);
                }
            }))
            .on_any_mouse_down(cx.listener(move |pane, e, window, cx| {
                pane.pointer_down(e, &down.borrow(), window, cx);
            }))
            .on_mouse_move(cx.listener(move |pane, e, window, cx| {
                pane.pointer_moved(e, &motion.borrow(), window, cx);
            }))
            .on_scroll(cx.listener(move |pane, e, window, cx| {
                pane.scroll_event(e, &scroll.borrow(), window, cx);
            }));
        for b in [MouseButton::Left, MouseButton::Right, MouseButton::Middle] {
            let up = bounds.clone();
            let release =
                move |pane: &mut Self, e: &MouseUpEvent, w: &mut Window, cx: &mut Context<Self>| {
                    pane.pointer_up(e, &up.borrow(), w, cx);
                };
            surface = surface
                .on_mouse_up(b, cx.listener(release.clone()))
                .on_mouse_up_out(b, cx.listener(release));
        }
        surface
    }

    fn dragging(&self) -> bool {
        self.buttons != 0 || self.sim.touch.active()
    }

    fn pointer_down(
        &mut self,
        e: &MouseDownEvent,
        viewport: &Viewport,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.visible
            || !self.control
            || !self.view.live()
            || self.switching_display()
            || self.menu.is_some()
            || self.settings.is_some()
            || self.sim.modal()
        {
            return;
        }
        let Some(button) = button(e.button) else {
            return;
        };
        if self.simulator {
            if button != 0 || self.sim.pointer_busy() {
                return;
            }
            if let Some(name) = viewport.button(e.position) {
                window.focus(&self.focus, cx);
                self.hold_hardware(name, cx);
            } else if let Some(message) =
                self.sim.touch.begin(viewport, e.position, e.modifiers.alt)
            {
                window.focus(&self.focus, cx);
                if !self.try_send(Command::Simulator(message)) {
                    self.sim.touch = Default::default();
                }
            } else {
                return;
            }
        } else if let Some(p) = viewport.normalized(e.position, false) {
            window.focus(&self.focus, cx);
            self.pointer = p;
            self.buttons |= 1 << button;
            self.request_control(cx);
            self.sync_modifiers(e.modifiers, window.capslock().on);
            self.input(Input::Button(
                p,
                button,
                true,
                e.click_count.clamp(1, 3) as u8,
                self.keyboard.modifiers,
            ));
        } else {
            return;
        }
        window.prevent_default();
        cx.stop_propagation();
    }

    fn pointer_up(
        &mut self,
        e: &MouseUpEvent,
        viewport: &Viewport,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.simulator {
            if e.button != MouseButton::Left {
                return;
            }
            if self.release_hardware() {
                cx.notify();
            } else if let Some(message) = self.sim.touch.end(viewport, e.position) {
                self.send(Command::Simulator(message));
            } else {
                return;
            }
            cx.stop_propagation();
            return;
        }
        let Some(button) = button(e.button) else {
            return;
        };
        if self.buttons & (1 << button) == 0 {
            return;
        }
        self.buttons &= !(1 << button);
        let p = viewport
            .normalized(e.position, true)
            .unwrap_or(self.pointer);
        self.pointer = p;
        self.sync_modifiers(e.modifiers, window.capslock().on);
        self.input(Input::Button(
            p,
            button,
            false,
            e.click_count.clamp(1, 3) as u8,
            self.keyboard.modifiers,
        ));
        cx.stop_propagation();
    }

    fn pointer_moved(
        &mut self,
        e: &MouseMoveEvent,
        viewport: &Viewport,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.simulator {
            self.hover_hardware(viewport.button(e.position), cx);
        }
        if !self.accepts_input() || !self.focus.is_focused(window) {
            return;
        }
        if self.simulator {
            if let Some(message) = self.sim.touch.move_to(viewport, e.position) {
                self.send(Command::Simulator(message));
            }
        } else if let Some(p) = viewport.normalized(e.position, self.buttons != 0) {
            self.pointer = p;
            self.input(Input::Move(
                p,
                flags(e.modifiers) | (self.keyboard.modifiers & 16),
            ));
        }
    }

    fn scroll_event(
        &mut self,
        e: &ScrollEvent,
        viewport: &Viewport,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(p) = viewport.normalized(e.position, false) else {
            return;
        };
        if self.simulator {
            if self.accepts_input()
                && self
                    .device()
                    .is_some_and(|d| d.device_type.product_family == "Apple Watch")
                && let Some(delta) = crown(e.delta)
            {
                self.send(Command::Simulator(json!({"crown":{"delta":delta}})));
            } else {
                return;
            }
        } else if self.accepts_input() && self.focus.is_focused(window) {
            self.sync_modifiers(e.modifiers, window.capslock().on);
            if let Some((x, y)) = self.scroll.add(e.delta) {
                self.pointer = p;
                self.input(Input::Scroll(p, x, y, self.keyboard.modifiers));
            }
        } else {
            return;
        }
        cx.stop_propagation();
    }

    pub(crate) fn release_pointer(&mut self) {
        if let Some(message) = self.sim.touch.cancel() {
            self.send(Command::Simulator(message));
        } else if self.capture.granted {
            for b in 0..3 {
                if self.buttons & (1 << b) != 0 {
                    self.send(Command::Input(Input::Button(self.pointer, b, false, 1, 0)));
                }
            }
        }
        self.buttons = 0;
    }
}
fn button(b: MouseButton) -> Option<u8> {
    match b {
        MouseButton::Left => Some(0),
        MouseButton::Right => Some(1),
        MouseButton::Middle => Some(2),
        _ => None,
    }
}
