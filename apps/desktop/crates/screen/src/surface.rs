use super::{
    ScreenPane,
    input::{Input, MODIFIERS, Pointer, flags, key},
    session::{Access, Command, Picture},
};
use gpui::{prelude::*, *};
use serde_json::json;
use std::{cell::Cell, rc::Rc, sync::Arc, time::Duration};

fn fit(area: Bounds<Pixels>, w: f32, h: f32) -> Bounds<Pixels> {
    let factor = (f32::from(area.size.width) / w).min(f32::from(area.size.height) / h);
    let size = size(px(w * factor), px(h * factor));
    Bounds::new(
        area.origin
            + point(
                (area.size.width - size.width) * 0.5,
                (area.size.height - size.height) * 0.5,
            ),
        size,
    )
}

fn normalized(rect: Bounds<Pixels>, position: Point<Pixels>, clamp: bool) -> Option<Pointer> {
    if rect.size.width <= px(0.)
        || rect.size.height <= px(0.)
        || (!clamp && !rect.contains(&position))
    {
        return None;
    }
    let p = position - rect.origin;
    Some(Pointer {
        x: (p.x / rect.size.width).clamp(0., 1.),
        y: (p.y / rect.size.height).clamp(0., 1.),
    })
}

fn paint(picture: &Picture, area: Bounds<Pixels>, radius: Pixels, window: &mut Window) {
    let horizontal = picture.turns % 2 == 1;
    let reversed = matches!(picture.turns, 1 | 2);
    let mut offset = 0.;
    for image in &picture.stripes {
        let pixels = image.size(0);
        let length = if horizontal {
            pixels.width.0
        } else {
            pixels.height.0
        } as f32
            / picture.height as f32;
        let start = if reversed {
            1. - offset - length
        } else {
            offset
        };
        let mut stripe = area;
        if horizontal {
            stripe.origin.x += area.size.width * start;
            stripe.size.width = area.size.width * length;
        } else {
            stripe.origin.y += area.size.height * start;
            stripe.size.height = area.size.height * length;
        }
        let _ = window.paint_image(area, stripe, radius.into(), image.clone(), 0, false);
        offset += length;
    }
}

impl ScreenPane {
    pub(super) fn surface(
        &self,
        picture: Arc<Picture>,
        cx: &mut Context<Self>,
    ) -> impl IntoElement + use<> {
        let bounds = Rc::new(Cell::new(Bounds::default()));
        let drawn = bounds.clone();
        let sim = self.simulator;
        let corner = self.corner_radius();
        let weak = cx.weak_entity();
        let dynamic = self.dynamic && self.view.resizable;
        let canvas = canvas(
            move |area, _, cx| {
                let (w, h) = (picture.width as f32, picture.height as f32);
                let rect = if picture.turns % 2 == 1 {
                    fit(area, h, w)
                } else {
                    fit(area, w, h)
                };
                drawn.set(rect);
                if dynamic {
                    let _ = weak.update(cx, |pane, cx| pane.resize_to(area, cx));
                }
                (picture, rect)
            },
            move |_, (picture, rect), window, _| {
                let radius = if sim {
                    rect.size.width.min(rect.size.height) * corner
                } else {
                    px(0.)
                };
                if sim {
                    window.paint_quad(
                        fill(rect.dilate(px(5.)), rgb(0x171719)).corner_radii(radius + px(5.)),
                    );
                }
                paint(&picture, rect, radius, window);
            },
        )
        .size_full();
        let down = bounds.clone();
        let motion = bounds.clone();
        let scroll = bounds.clone();
        let mut surface = div()
            .size_full()
            .track_focus(&self.focus)
            .child(canvas)
            .on_any_mouse_down(
                cx.listener(move |pane, event: &MouseDownEvent, window, cx| {
                    let area = down.get();
                    let Some(p) = normalized(area, event.position, false) else {
                        return;
                    };
                    if !pane.control {
                        return;
                    }
                    window.focus(&pane.focus, cx);
                    if !pane.simulator && pane.view.access != Access::Granted {
                        pane.send(Command::Control(true));
                        return;
                    }
                    let Some(button) = button(event.button) else {
                        return;
                    };
                    if pane.simulator && button != 0 {
                        return;
                    }
                    pane.pointer = p;
                    pane.buttons |= 1 << button;
                    if pane.simulator {
                        pane.pinching = event.modifiers.alt;
                        let band = px(12.);
                        let point = event.position - area.origin;
                        let edge = if point.y >= area.size.height - band {
                            Some("bottom")
                        } else if point.y <= band {
                            Some("top")
                        } else if point.x <= band {
                            Some("left")
                        } else if point.x >= area.size.width - band {
                            Some("right")
                        } else {
                            None
                        };
                        pane.touch("began", p, edge);
                    } else {
                        pane.sync_modifiers(event.modifiers, window.capslock().on);
                        pane.send(Command::Input(Input::Button(
                            p,
                            button,
                            true,
                            event.click_count.clamp(1, 3) as u8,
                            pane.modifiers,
                        )));
                    }
                    cx.stop_propagation();
                }),
            )
            .on_mouse_move(cx.listener(move |pane, e: &MouseMoveEvent, _, _| {
                let Some(p) = normalized(motion.get(), e.position, pane.buttons != 0) else {
                    return;
                };
                pane.pointer = p;
                if pane.simulator && pane.buttons != 0 {
                    pane.touch("moved", p, None);
                } else if pane.control && pane.view.access == Access::Granted {
                    pane.send(Command::Input(Input::Move(
                        p,
                        flags(e.modifiers) | (pane.modifiers & 16),
                    )));
                }
            }))
            .on_scroll(cx.listener(move |pane, e: &ScrollEvent, window, cx| {
                let Some(p) = normalized(scroll.get(), e.position, false) else {
                    return;
                };
                let delta = e.delta.pixel_delta(px(20.));
                let value = |v: Pixels| f32::from(v).round().clamp(-4096., 4096.) as i32;
                if pane
                    .device()
                    .is_some_and(|d| d.device_type.product_family == "Apple Watch")
                {
                    pane.send(Command::Simulator(
                        json!({"crown":{"delta":f32::from(delta.y)/40.}}),
                    ));
                } else if pane.control && pane.view.access == Access::Granted {
                    pane.sync_modifiers(e.modifiers, window.capslock().on);
                    pane.send(Command::Input(Input::Scroll(
                        p,
                        value(delta.x),
                        value(delta.y),
                        flags(e.modifiers) | (pane.modifiers & 16),
                    )));
                }
                cx.stop_propagation();
            }))
            .on_modifiers_changed(cx.listener(|p, e: &ModifiersChangedEvent, _, _| {
                p.sync_modifiers(e.modifiers, e.capslock.on)
            }))
            .on_key_down(cx.listener(|p, e: &KeyDownEvent, w, cx| {
                p.keyboard(&e.keystroke, true, e.is_held, w, cx)
            }))
            .on_key_up(cx.listener(|p, e: &KeyUpEvent, w, cx| {
                p.keyboard(&e.keystroke, false, false, w, cx)
            }));
        for b in [MouseButton::Left, MouseButton::Right, MouseButton::Middle] {
            let up = bounds.clone();
            let release =
                move |pane: &mut Self, e: &MouseUpEvent, _: &mut Window, _: &mut Context<Self>| {
                    let Some(b) = button(e.button) else { return };
                    if pane.buttons & (1 << b) == 0 {
                        return;
                    }
                    pane.buttons &= !(1 << b);
                    if let Some(p) = normalized(up.get(), e.position, true) {
                        if pane.simulator {
                            pane.touch("ended", p, None);
                        } else {
                            pane.send(Command::Input(Input::Button(
                                p,
                                b,
                                false,
                                1,
                                flags(e.modifiers) | (pane.modifiers & 16),
                            )));
                        }
                    }
                };
            surface = surface
                .on_mouse_up(b, cx.listener(release.clone()))
                .on_mouse_up_out(b, cx.listener(release));
        }
        surface
    }

    fn resize_to(&mut self, area: Bounds<Pixels>, cx: &mut Context<Self>) {
        let size = (
            f32::from(area.size.width).clamp(640., 3840.) as u16,
            f32::from(area.size.height).clamp(480., 2160.) as u16,
        );
        if self.last_size == Some(size) {
            return;
        }
        self.last_size = Some(size);
        self.resize = Some(cx.spawn(async move |weak, cx| {
            cx.background_executor()
                .timer(Duration::from_millis(400))
                .await;
            let _ = weak.update(cx, |p, _| p.send(Command::Resize(Some(size))));
        }));
    }
    fn touch(&self, phase: &str, p: Pointer, edge: Option<&str>) {
        let mut touches = vec![json!({"id":0,"x":p.x,"y":p.y})];
        if self.pinching {
            touches.push(json!({"id":1,"x":1.-p.x,"y":1.-p.y}));
        } else if let Some(edge) = edge {
            touches[0]["edge"] = json!(edge);
        }
        self.send(Command::Simulator(
            json!({"touch":{"phase":phase,"touches":touches}}),
        ));
    }
    fn keyboard(
        &mut self,
        stroke: &Keystroke,
        down: bool,
        repeat: bool,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let m = stroke.modifiers;
        if m.control && m.alt && stroke.key == "escape" {
            self.release(cx);
            w.blur(cx);
            cx.stop_propagation();
            return;
        }
        if self.simulator && m.platform {
            if down {
                match stroke.key.as_str() {
                    "h" if m.shift => self.press("home", cx),
                    "k" => self.press("hid:12:184", cx),
                    "left" | "right" => self.send(Command::Simulator(
                        self.view.device.rotate(stroke.key == "right"),
                    )),
                    "s" => self.screenshot(cx),
                    _ => return,
                }
            }
            cx.stop_propagation();
            return;
        }
        if !self.simulator && (!self.control || self.view.access != Access::Granted) {
            return;
        }
        self.sync_modifiers(m, w.capslock().on);
        let name = stroke.key.clone();
        let Some(k) = (if down {
            key(stroke)
        } else {
            self.keys.remove(&name)
        }) else {
            return;
        };
        if down {
            self.keys.insert(name, k);
        }
        self.send(Command::Input(Input::Key(k, down, repeat, self.modifiers)));
        cx.stop_propagation();
        w.prevent_default();
    }
    fn sync_modifiers(&mut self, m: Modifiers, capslock: bool) {
        if !self.simulator && (!self.control || self.view.access != Access::Granted) {
            return;
        }
        let next = if self.simulator {
            flags(m) & 7
        } else {
            flags(m) | ((capslock as u8) << 4)
        };
        for (bit, key) in MODIFIERS {
            if (next ^ self.modifiers) & bit != 0 {
                self.modifiers ^= bit;
                self.send(Command::Input(Input::Key(
                    key,
                    next & bit != 0,
                    false,
                    self.modifiers,
                )));
            }
        }
        self.modifiers = next;
    }
    pub(super) fn release(&mut self, cx: &mut Context<Self>) {
        if self.simulator && self.buttons != 0 {
            self.touch("cancelled", self.pointer, None);
        } else {
            for button in 0..3 {
                if self.buttons & (1 << button) != 0 {
                    self.send(Command::Input(Input::Button(
                        self.pointer,
                        button,
                        false,
                        1,
                        0,
                    )));
                }
            }
        }
        self.buttons = 0;
        for (_, key) in std::mem::take(&mut self.keys) {
            self.send(Command::Input(Input::Key(
                key,
                false,
                false,
                self.modifiers,
            )));
        }
        self.sync_modifiers(Modifiers::default(), false);
        if !self.simulator {
            self.send(Command::Control(false));
        }
        cx.notify();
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

#[cfg(test)]
mod tests {
    use super::{Bounds, Pointer, fit, normalized, point, px, size};
    #[test]
    fn letterbox_ignores_bars_but_drag_release_clamps() {
        let rect = fit(
            Bounds::new(point(px(10.), px(20.)), size(px(200.), px(200.))),
            200.,
            100.,
        );
        assert_eq!(
            normalized(rect, point(px(110.), px(120.)), false),
            Some(Pointer { x: 0.5, y: 0.5 })
        );
        let outside = point(px(10.), px(45.));
        assert_eq!(normalized(rect, outside, false), None);
        assert_eq!(
            normalized(rect, outside, true),
            Some(Pointer { x: 0., y: 0. })
        );
    }
}
