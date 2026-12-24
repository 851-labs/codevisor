use super::{Scene, chrome::HardwareButton};
use crate::{ScreenPane, session::Command};
use gpui::{
    A11ySubtreeBuilder, AccessibleAction, Bounds, Context, Entity, Role, Window, accesskit,
};
use serde_json::json;
use std::{
    cell::RefCell,
    collections::HashMap,
    rc::Rc,
    time::{Duration, Instant},
};

#[derive(Default)]
pub(super) struct Hardware {
    hovered: Option<String>,
    pressed: Option<String>,
    slides: HashMap<String, Slide>,
}

struct Slide {
    at: Instant,
    from: f32,
    to: f32,
}

impl Slide {
    const DURATION: Duration = Duration::from_millis(150);

    fn value(&self, now: Instant) -> f32 {
        let t = (now.duration_since(self.at).as_secs_f32() / Self::DURATION.as_secs_f32()).min(1.);
        self.to + (self.from - self.to) * (1. - t).powi(3)
    }
}

impl Hardware {
    pub(super) fn held(&self) -> bool {
        self.pressed.is_some()
    }

    fn active(&self) -> Option<&str> {
        self.pressed.as_deref().or(self.hovered.as_deref())
    }

    fn update(&mut self, now: Instant, change: impl FnOnce(&mut Self)) {
        let old = self.active().map(str::to_owned);
        change(self);
        if old.as_deref() == self.active() {
            return;
        }
        self.slides
            .retain(|_, slide| now.duration_since(slide.at) < Slide::DURATION);
        let new = self.active().map(str::to_owned);
        for (name, to) in [(old, 0.), (new, 1.)] {
            if let Some(name) = name {
                let from = self
                    .slides
                    .get(&name)
                    .map_or(1. - to, |slide| slide.value(now));
                self.slides.insert(name, Slide { at: now, from, to });
            }
        }
    }

    pub(super) fn paint(&self, now: Instant) -> Buttons {
        let moving = self
            .slides
            .iter()
            .filter(|(_, slide)| now.duration_since(slide.at) < Slide::DURATION)
            .map(|(name, slide)| (name.clone(), slide.value(now)))
            .collect();
        Buttons {
            active: self.active().map(str::to_owned),
            pressed: self.pressed.is_some(),
            moving,
        }
    }
}

#[derive(Default)]
pub(super) struct Buttons {
    active: Option<String>,
    pressed: bool,
    moving: Vec<(String, f32)>,
}

impl Buttons {
    pub fn animating(&self) -> bool {
        !self.moving.is_empty()
    }

    pub fn pressed(&self, name: &str) -> bool {
        self.pressed && self.active.as_deref() == Some(name)
    }

    fn progress(&self, name: &str) -> f32 {
        self.moving.iter().find(|(id, _)| id == name).map_or_else(
            || {
                if self.active.as_deref() == Some(name) {
                    1.
                } else {
                    0.
                }
            },
            |(_, t)| *t,
        )
    }

    pub fn frame(&self, button: &HardwareButton) -> Bounds<f32> {
        let t = self.progress(&button.name);
        let delta = button.rollover.origin - button.normal.origin;
        Bounds::new(
            button.normal.origin + delta.map(|v| v * t),
            button.normal.size,
        )
    }
}

pub(crate) struct AccessibleHardware {
    udid: String,
    scale: f32,
    actions: RefCell<Vec<(accesskit::NodeId, String)>>,
}

impl AccessibleHardware {
    pub(crate) fn populate(&self, scene: &Scene, builder: &mut A11ySubtreeBuilder) {
        for (button, frame) in scene.hardware_frames() {
            let id = builder.synthetic_node_id((&self.udid, &button.name));
            let mut node = accesskit::Node::new(Role::Button);
            node.set_label(button.label.as_str());
            node.add_action(AccessibleAction::Click);
            let rect = frame.map(|v| f64::from(f32::from(v) * self.scale));
            node.set_bounds(accesskit::Rect {
                x0: rect.left(),
                y0: rect.top(),
                x1: rect.right(),
                y1: rect.bottom(),
            });
            if builder.push_child(id, node) {
                self.actions.borrow_mut().push((id, button.name.clone()));
            }
        }
    }

    pub(crate) fn listen(&self, entity: &Entity<ScreenPane>, window: &mut Window) {
        for (id, name) in self.actions.take() {
            let weak = entity.downgrade();
            let udid = self.udid.clone();
            window.on_a11y_action(id, AccessibleAction::Click, move |_, window, cx| {
                let _ = weak.update(cx, |pane, cx| pane.press_hardware(&udid, &name, window, cx));
            });
        }
    }
}

fn button(name: &str, down: bool) -> Command {
    Command::Simulator(json!({"button":{"name":name,"down":down}}))
}

impl ScreenPane {
    pub(super) fn press(&self, name: &str, cx: &mut Context<Self>) -> bool {
        let Some(tx) = self.view.commands.clone() else {
            return false;
        };
        if !self.try_send(button(name, true)) {
            return false;
        }
        let release = button(name, false);
        cx.spawn(async move |_, cx| {
            cx.background_executor()
                .timer(Duration::from_millis(100))
                .await;
            let _ = tx.send(release).await;
        })
        .detach();
        true
    }

    pub(crate) fn accessible_hardware(&self, window: &Window) -> Option<Rc<AccessibleHardware>> {
        if !window.is_a11y_active()
            || !self.device_controls()?.live
            || self.sim.face.as_ref()?.buttons.is_empty()
        {
            return None;
        }
        Some(Rc::new(AccessibleHardware {
            udid: self.preferred.clone()?,
            scale: window.scale_factor(),
            actions: RefCell::default(),
        }))
    }

    pub(super) fn press_hardware(
        &self,
        udid: &str,
        name: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.preferred.as_deref() == Some(udid)
            && self.device_controls().is_some_and(|controls| controls.live)
            && !self.sim.pointer_busy()
            && self
                .sim
                .face
                .as_ref()
                .is_some_and(|face| face.buttons.iter().any(|b| b.name == name))
        {
            window.focus(&self.focus, cx);
            self.press(name, cx);
        }
    }

    pub(crate) fn hardware_hint(&self) -> Option<String> {
        let hovered = self.sim.hardware.hovered.as_ref()?;
        self.sim
            .face
            .as_ref()?
            .buttons
            .iter()
            .find(|b| &b.name == hovered)
            .map(|b| b.label.clone())
    }

    pub(crate) fn hover_hardware(&mut self, name: Option<&str>, cx: &mut Context<Self>) {
        let hardware = &mut self.sim.hardware;
        if hardware.hovered.as_deref() != name {
            hardware.update(Instant::now(), |h| h.hovered = name.map(str::to_owned));
            cx.notify();
        }
    }

    pub(crate) fn hold_hardware(&mut self, name: &str, cx: &mut Context<Self>) {
        if self.sim.hardware.held() || !self.try_send(button(name, true)) {
            return;
        }
        self.sim
            .hardware
            .update(Instant::now(), |h| h.pressed = Some(name.to_owned()));
        cx.notify();
    }

    pub(crate) fn release_hardware(&mut self) -> bool {
        let hardware = &mut self.sim.hardware;
        let Some(name) = hardware.pressed.clone() else {
            return false;
        };
        hardware.update(Instant::now(), |h| h.pressed = None);
        self.send(button(&name, false));
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reversing_rollover_is_continuous_and_pressed_art_survives_a_drag_outside() {
        let now = Instant::now();
        let half = now + Slide::DURATION / 2;
        let end = half + Slide::DURATION;
        let mut hardware = Hardware::default();
        hardware.update(now, |h| h.hovered = Some("lock".into()));
        let midway = hardware.paint(half).progress("lock");
        assert!(midway > 0. && midway < 1.);
        hardware.update(half, |h| h.hovered = None);
        assert_eq!(hardware.paint(half).progress("lock"), midway);
        assert_eq!(hardware.paint(end).progress("lock"), 0.);
        assert!(!hardware.paint(end).animating());
        hardware.update(end, |h| h.pressed = Some("lock".into()));
        hardware.update(end, |h| h.hovered = Some("volume".into()));
        assert!(hardware.paint(end).pressed("lock"));
        assert_eq!(hardware.paint(end + Slide::DURATION).progress("lock"), 1.);
    }
}
