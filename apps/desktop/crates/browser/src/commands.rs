use crate::{
    BrowserPane, Controls, Phase, find::Find, location, platform::Action, suggestions::Suggestions,
};
use gpui::{App, Context, Entity, Global, KeyBinding, KeyDownEvent, Window, prelude::*};
use gpui_component::input::{InputEvent, InputState};
use std::time::Duration;

#[derive(gpui::Action, Clone, Copy, PartialEq, Eq)]
#[action(namespace = desktop_browser, no_json)]
pub enum Command {
    Location,
    Back,
    Forward,
    Stop,
    Reload,
    HardReload,
    Find,
    Next,
    Previous,
    CloseFind,
    ZoomIn,
    ZoomOut,
    ZoomReset,
    ZoomMenu,
    Downloads(bool),
}

struct Bindings;
impl Global for Bindings {}

pub fn install(cx: &mut App) {
    if cx.has_global::<Bindings>() {
        return;
    }
    cx.set_global(Bindings);
    cx.bind_keys(bindings());
}

fn bindings() -> Vec<KeyBinding> {
    use Command::*;
    [
        ("cmd-l", "ctrl-l", Location),
        ("cmd-r", "ctrl-r", Reload),
        ("cmd-shift-r", "ctrl-shift-r", HardReload),
        ("cmd-f", "ctrl-f", Find),
        ("cmd-g", "ctrl-g", Next),
        ("cmd-shift-g", "ctrl-shift-g", Previous),
        ("cmd-[", "alt-left", Back),
        ("cmd-]", "alt-right", Forward),
        ("cmd-=", "ctrl-=", ZoomIn),
        ("cmd-+", "ctrl-+", ZoomIn),
        ("cmd-shift-=", "ctrl-shift-=", ZoomIn),
        ("cmd--", "ctrl--", ZoomOut),
        ("cmd-0", "ctrl-0", ZoomReset),
    ]
    .into_iter()
    .map(|(mac, other, action)| {
        KeyBinding::new(
            if cfg!(target_os = "macos") {
                mac
            } else {
                other
            },
            action,
            Some("BrowserPane"),
        )
    })
    .collect()
}

#[cfg(target_os = "macos")]
pub fn reserve(native: &gpui::NativeView) {
    native.reserve_action::<Command>();
}

impl BrowserPane {
    pub(super) fn install_controls(
        &mut self,
        profile: crate::BrowserProfile,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let address = cx.new(|cx| {
            InputState::new(window, cx)
                .placeholder("Search or enter website name")
                .default_value(location::display(&self.page.url))
        });
        let find_input = cx.new(|cx| InputState::new(window, cx).placeholder("Find on page"));
        self.subscriptions
            .push(cx.subscribe_in(&address, window, Self::address_event));
        self.subscriptions
            .push(cx.subscribe_in(&find_input, window, Self::find_event));
        let history = profile.history(cx);
        self.subscriptions
            .push(cx.subscribe_in(&history, window, Self::history_event));
        let downloads = crate::downloads::Downloads::shared(&profile, cx);
        self.subscriptions
            .push(cx.observe(&downloads, |_, _, cx| cx.notify()));
        self.controls = Some(Controls {
            downloads,
            show_downloads: false,
            profile,
            history,
            results_scroll: gpui::ScrollHandle::new(),
            address,
            editing: false,
            last_input: String::new(),
            suggestions: Suggestions::default(),
            query: None,
            find_input,
            find: Find::default(),
            zoom_popover: None,
        });
    }

    pub(super) fn command(
        &mut self,
        command: Command,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        use Command::*;
        let Some(controls) = &mut self.controls else {
            return;
        };
        #[cfg(not(target_os = "macos"))]
        if (matches!(command, Location | Find)
            || matches!(command, Next | Previous) && !controls.find.visible)
            && let Some(session) = &self.session
        {
            session.view.focus_host();
        }
        match command {
            Downloads(show) => controls.show_downloads = show,
            Location => self.edit_address(window, cx),
            Back | Forward => {
                if (command == Back && !self.page.back)
                    || (command == Forward && !self.page.forward)
                {
                    return;
                }
                self.activation = None;
                self.diagnosis = None;
                self.phase = Phase::Showing;
                self.perform(if command == Back {
                    Action::Back
                } else {
                    Action::Forward
                });
            }
            Reload | HardReload => {
                if self.session.is_none() || !matches!(self.phase, Phase::Showing) {
                    self.start(false, false, window, cx);
                } else {
                    self.page.loading = true;
                    self.perform(Action::Reload {
                        bypass_cache: command == HardReload,
                    });
                }
            }
            Stop => {
                if matches!(self.phase, Phase::Opening) {
                    self.detach();
                    self.phase = Phase::Stopped;
                } else {
                    self.perform(Action::Stop);
                }
                self.page.loading = false;
            }
            Find | Next | Previous => {
                if !controls.find.visible || command == Find {
                    let refresh = !controls.find.visible;
                    controls.find.visible = true;
                    controls.find_input.update(cx, |field, cx| {
                        field.focus(window, cx);
                        field.select_all(window, cx);
                    });
                    if refresh {
                        self.run_find(0);
                    }
                } else {
                    self.run_find(if command == Previous { -1 } else { 1 });
                }
            }
            CloseFind => {
                controls.find.visible = false;
                self.run_find(0);
                self.focus_page(window, cx);
            }
            ZoomIn | ZoomOut | ZoomReset | ZoomMenu => {
                if command != ZoomMenu {
                    let step = match command {
                        ZoomIn => 1,
                        ZoomOut => -1,
                        _ => 0,
                    };
                    let Some(percent) = self.page.zoom_target(step) else {
                        return;
                    };
                    self.page.zoom = percent;
                    self.perform(Action::Zoom(f64::from(percent) / 100.0));
                }
                self.show_zoom(cx);
            }
        }
        cx.notify();
    }

    fn show_zoom(&mut self, cx: &mut Context<Self>) {
        let Some(controls) = &mut self.controls else {
            return;
        };
        controls.zoom_popover = Some(cx.spawn(async move |weak, cx| {
            cx.background_executor().timer(Duration::from_secs(3)).await;
            let _ = weak.update(cx, |pane, cx| {
                if let Some(controls) = &mut pane.controls {
                    controls.zoom_popover = None;
                }
                cx.notify();
            });
        }));
    }

    pub(super) fn key_down(
        &mut self,
        event: &KeyDownEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(controls) = &mut self.controls else {
            return;
        };
        let key = event.keystroke.key.as_str();
        if key == "escape" && controls.show_downloads {
            controls.show_downloads = false;
        } else if controls.editing && !controls.address.read(cx).is_composing() {
            match key {
                "up" | "down" if !controls.suggestions.items.is_empty() => {
                    controls.suggestions.select(key == "down");
                    if let Some(index) = controls.suggestions.selected_row() {
                        controls.results_scroll.scroll_to_item(index);
                    }
                }
                "escape" => {
                    self.finish_edit(window, cx);
                    self.focus_page(window, cx);
                }
                _ => return,
            }
        } else if key == "escape"
            && controls.find.visible
            && !controls.find_input.read(cx).is_composing()
        {
            self.command(Command::CloseFind, window, cx);
        } else if key == "escape" && self.page.loading {
            self.command(Command::Stop, window, cx);
        } else {
            return;
        }
        cx.stop_propagation();
        cx.notify();
    }

    fn find_event(
        &mut self,
        field: &Entity<InputState>,
        event: &InputEvent,
        _: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(c) = &mut self.controls else { return };
        match event {
            InputEvent::Change if !field.read(cx).is_composing() => {
                c.find.query = field.read(cx).value().to_string();
                self.run_find(0);
            }
            InputEvent::PressEnter { shift, .. } => self.run_find(if *shift { -1 } else { 1 }),
            _ => return,
        }
        cx.notify();
    }

    pub(super) fn run_find(&mut self, step: i8) {
        let (Some(c), Some(session)) = (&mut self.controls, &self.session) else {
            return;
        };
        let (revision, script) = c.find.request(step);
        session.view.find(revision, &script);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shortcut_map_binds_location_find_and_literal_minus() {
        let bindings = bindings();
        for (key, expected) in [
            ("l", Command::Location),
            ("f", Command::Find),
            ("-", Command::ZoomOut),
        ] {
            let binding = bindings
                .iter()
                .find(|binding| {
                    let stroke = &binding.keystrokes()[0];
                    stroke.key() == key
                        && if cfg!(target_os = "macos") {
                            stroke.modifiers().platform
                        } else {
                            stroke.modifiers().control
                        }
                })
                .unwrap();
            assert!(binding.action().as_any().downcast_ref::<Command>() == Some(&expected));
        }
    }
}
