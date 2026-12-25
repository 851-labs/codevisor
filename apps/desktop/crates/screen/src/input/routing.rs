use crate::{ScreenPane, SimulatorCommand, session::Command};
use gpui::{Context, FocusHandle, Keystroke, Modifiers, Subscription, Window};

#[derive(Clone, Copy, PartialEq, Debug)]
enum Shortcut {
    Release,
    Local,
}

fn shortcut(
    stroke: &Keystroke,
    simulator: bool,
    local_screenshots: bool,
    mac: bool,
) -> Option<Shortcut> {
    let m = stroke.modifiers;
    let name = stroke.key.as_str();
    if m.control && m.alt && name == "escape" {
        return Some(Shortcut::Release);
    }
    if !simulator {
        let capture = m.platform
            && (matches!(name, "#" | "$" | "%" | "^")
                || (m.shift && matches!(name, "3" | "4" | "5" | "6")));
        let other = !mac
            && (matches!(name, "print" | "printscreen") || (m.platform && m.shift && name == "s"));
        return (local_screenshots && (capture || other)).then_some(Shortcut::Local);
    }
    let reserved = m.platform || (!mac && m.control && SimulatorCommand::is_shortcut(stroke, mac));
    reserved.then_some(Shortcut::Local)
}

impl ScreenPane {
    pub(crate) fn intercept(focus: FocusHandle, cx: &mut Context<Self>) -> Subscription {
        let weak = cx.weak_entity();
        cx.intercept_keystrokes(move |event, window, cx| {
            let stroke = &event.keystroke;
            let m = stroke.modifiers;
            if !(m.platform || m.control || m.alt)
                || !focus.is_focused(window)
                || !window.is_window_active()
            {
                return;
            }
            let _ = weak.update(cx, |p, cx| {
                if !p.simulator
                    && matches!(
                        event.input_preference,
                        gpui::InputPreference::CharacterInput
                    )
                {
                    return;
                }
                let repeat = p.keyboard.is_held(stroke);
                p.key_event(stroke, true, repeat, window, cx);
            });
        })
    }

    pub(crate) fn accepts_input(&self) -> bool {
        self.visible
            && self.view.live()
            && !self.switching_display()
            && self.control
            && self.menu.is_none()
            && self.settings.is_none()
            && !self.sim.modal()
            && (self.simulator || self.capture.active())
    }

    pub(crate) fn key_event(
        &mut self,
        stroke: &Keystroke,
        down: bool,
        repeat: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.accepts_input() || !self.focus.is_focused(window) {
            return;
        }
        let action = shortcut(
            stroke,
            self.simulator,
            self.local_screenshots,
            cfg!(target_os = "macos"),
        );
        if self.composition.active() && action != Some(Shortcut::Release) {
            return;
        }
        if down && let Some(command) = action {
            match command {
                Shortcut::Local => return,
                Shortcut::Release => {
                    self.release(cx);
                    window.blur(cx);
                }
            }
        } else {
            let Some(events) =
                self.keyboard
                    .stroke(stroke, down, repeat, self.simulator, window.capslock().on)
            else {
                return;
            };
            for event in events {
                self.input(event);
            }
        }
        cx.stop_propagation();
        window.prevent_default();
    }

    pub(crate) fn sync_modifiers(&mut self, m: Modifiers, capslock: bool) {
        if !self.accepts_input() || self.composition.active() {
            return;
        }
        for event in self.keyboard.sync(m, capslock, self.simulator) {
            self.input(event);
        }
    }

    pub(crate) fn clear_input(&mut self) {
        self.local_cursor.clear();
        self.buttons = 0;
        self.sim.touch = Default::default();
        self.composition = Default::default();
        self.keyboard = Default::default();
        self.scroll = Default::default();
    }

    pub(crate) fn suspend_input(&mut self) {
        self.release_hardware();
        self.release_pointer();
        if self.simulator || self.capture.granted {
            for event in self.keyboard.release(self.simulator) {
                self.send(Command::Input(event));
            }
        }
        self.clear_input();
        if !self.capture.granted {
            self.drop_control();
        }
    }

    pub(crate) fn release(&mut self, cx: &mut Context<Self>) {
        self.stop_sharing();
        self.lose_focus(cx);
    }

    pub(crate) fn lose_focus(&mut self, cx: &mut Context<Self>) {
        if let Some(share) = &mut self.shared_clipboard {
            share.pause();
        }
        if self.menu == Some("Share Clipboard") {
            self.menu = None;
        }
        self.suspend_input();
        self.drop_control();
        cx.notify();
    }

    pub(crate) fn drop_control(&mut self) {
        self.local_cursor.clear();
        if self.capture.active() {
            self.capture.cancel();
            self.send(Command::Control(None));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn simulator_shortcuts_are_scoped_to_the_platform_accelerator() {
        let mut k = Keystroke {
            key: "k".into(),
            modifiers: Modifiers {
                control: true,
                ..Default::default()
            },
            ..Default::default()
        };
        assert_eq!(shortcut(&k, true, true, false), Some(Shortcut::Local));
        assert_eq!(shortcut(&k, true, true, true), None);
        assert_eq!(shortcut(&k, false, true, false), None);
        k.modifiers.alt = true;
        assert_eq!(shortcut(&k, true, true, false), None);
        k.modifiers = Modifiers {
            shift: true,
            platform: true,
            ..Default::default()
        };
        k.key = "h".into();
        assert_eq!(shortcut(&k, true, true, true), Some(Shortcut::Local));
        k.key = "4".into();
        assert_eq!(shortcut(&k, false, true, true), Some(Shortcut::Local));
        assert_eq!(shortcut(&k, false, false, true), None);
        k.modifiers.shift = false;
        for key in ["#", "$", "%", "^"] {
            k.key = key.into();
            assert_eq!(shortcut(&k, false, true, true), Some(Shortcut::Local));
            assert_eq!(shortcut(&k, false, false, true), None);
        }
        k.modifiers = Modifiers::default();
        k.key = "print".into();
        assert_eq!(shortcut(&k, false, true, false), Some(Shortcut::Local));
        assert_eq!(shortcut(&k, false, false, false), None);
        k.modifiers = Modifiers {
            control: true,
            alt: true,
            ..Default::default()
        };
        k.key = "escape".into();
        assert_eq!(shortcut(&k, false, false, false), Some(Shortcut::Release));
    }
}
