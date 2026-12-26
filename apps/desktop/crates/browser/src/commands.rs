mod availability;
mod zoom;

use crate::{
    BrowserPane, Controls, Phase, find::Find, location, platform::Action, suggestions::Suggestions,
};
use gpui::{App, Context, Entity, Global, KeyBinding, KeyDownEvent, Window, prelude::*};
use gpui_component::input::{InputEvent, InputState};
pub(super) use zoom::ZoomPopover;

#[derive(gpui::Action, Clone, Copy, PartialEq, Eq)]
#[action(namespace = desktop_browser, no_json)]
pub enum Command {
    Location,
    Back,
    Forward,
    Stop,
    Reload,
    HardReload,
    DeveloperTools,
    Viewport,
    UnloadInactive,
    Find,
    Next,
    Previous,
    CloseFind,
    ZoomIn,
    ZoomOut,
    ZoomReset,
    ZoomMenu,
    PictureInPicture,
    Downloads(bool),
}

struct Bindings;
impl Global for Bindings {}

#[derive(gpui::Action, Clone, PartialEq)]
#[action(namespace = desktop_browser, no_json, no_register)]
struct PassToDesktop;

pub fn install(cx: &mut App) {
    if cx.has_global::<Bindings>() {
        return;
    }
    cx.set_global(Bindings);
    cx.bind_keys(bindings(cfg!(target_os = "macos")));
}

fn bindings(mac: bool) -> Vec<KeyBinding> {
    use Command::*;
    let browser = |key, action| KeyBinding::new(key, action, Some("BrowserPane"));
    let mut keys = [
        ("cmd-l", "ctrl-l", Location),
        ("cmd-r", "ctrl-r", Reload),
        ("cmd-shift-r", "ctrl-shift-r", HardReload),
        ("cmd-alt-i", "ctrl-shift-i", DeveloperTools),
        ("cmd-f", "ctrl-f", Find),
        ("cmd-g", "ctrl-g", Next),
        ("cmd-shift-g", "ctrl-shift-g", Previous),
        ("cmd-[", "alt-left", Back),
        ("cmd-]", "alt-right", Forward),
        ("cmd-=", "ctrl-=", ZoomIn),
        ("cmd-+", "ctrl-+", ZoomIn),
        ("cmd-shift-+", "ctrl-shift-+", ZoomIn),
        ("cmd-shift-=", "ctrl-shift-=", ZoomIn),
        ("cmd--", "ctrl--", ZoomOut),
        ("cmd-0", "ctrl-0", ZoomReset),
    ]
    .into_iter()
    .map(|(apple, other, action)| browser(if mac { apple } else { other }, action))
    .collect::<Vec<_>>();
    if mac {
        keys.extend(
            ["cmd-shift-t", "cmd-k", "cmd-shift-k"]
                .map(|key| KeyBinding::new(key, PassToDesktop, Some("Desktop > BrowserPane"))),
        );
    } else {
        keys.extend([
            browser("f3", Next),
            browser("shift-f3", Previous),
            browser("f5", Reload),
            browser("shift-f5", HardReload),
            browser("ctrl-f5", HardReload),
            browser("f12", DeveloperTools),
        ]);
    }
    keys
}

#[cfg(target_os = "macos")]
pub fn reserve(native: &gpui::NativeView) {
    native.reserve_action::<Command>();
    native.reserve_action::<PassToDesktop>();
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
            .push(cx.observe(&history, |_, _, cx| cx.notify()));
        self.subscriptions
            .push(cx.subscribe_in(&history, window, Self::history_event));
        let downloads = crate::downloads::Downloads::shared(&profile, cx);
        crate::retention::register(cx);
        self.subscriptions
            .push(cx.observe(&downloads, |_, _, cx| cx.notify()));
        self.controls = Some(Controls {
            document: Default::default(),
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
            viewport: None,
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
        if !self.can_execute(command) {
            return;
        }
        let Some(controls) = &mut self.controls else {
            return;
        };
        #[cfg(not(target_os = "macos"))]
        if (matches!(command, Location | Find | Viewport)
            || matches!(command, Next | Previous) && !controls.find.visible)
            && let Some(session) = &self.session
        {
            session.view.focus_host();
        }
        match command {
            UnloadInactive => crate::retention::unload(cx),
            Viewport => self.toggle_viewport(window, cx),
            Downloads(show) => {
                controls.zoom_popover = None;
                controls.show_downloads = show;
            }
            DeveloperTools => {
                self.retention.protect();
                #[cfg(target_os = "macos")]
                self.route(crate::BrowserRoute::DeveloperTools, window, cx);
                #[cfg(not(target_os = "macos"))]
                self.perform(Action::DeveloperTools);
            }
            PictureInPicture => self.inspect_document(false, true),
            Location => self.edit_address(window, cx),
            Back | Forward => {
                controls.zoom_popover = None;
                self.activation.cancel();
                self.diagnosis = None;
                self.phase = Phase::Showing;
                self.perform(if command == Back {
                    Action::Back
                } else {
                    Action::Forward
                });
            }
            Reload | HardReload => {
                controls.zoom_popover = None;
                controls.document.reset();
                self.activation.cancel();
                self.diagnosis = None;
                if let Some(session) = &self.session
                    && matches!(self.phase, Phase::Failed(_))
                {
                    self.phase = Phase::Showing;
                    self.page.begin_loading();
                    session
                        .view
                        .navigate(&crate::platform::target(&self.page.url));
                } else if self.session.is_none() || !matches!(self.phase, Phase::Showing) {
                    self.start(crate::Start::Load, window, cx);
                } else {
                    self.page.begin_loading();
                    self.perform(Action::Reload {
                        bypass_cache: command == HardReload,
                    });
                }
            }
            Stop => {
                self.activation.cancel();
                if matches!(self.phase, Phase::Opening) {
                    self.detach();
                    self.phase = Phase::Stopped;
                } else {
                    self.perform(Action::Stop);
                }
                self.page.cancel_provisional();
                self.update_address(window, cx);
            }
            Find | Next | Previous => {
                controls.show_downloads = false;
                controls.zoom_popover = None;
                controls.dismiss_suggestions();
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
            ZoomMenu => self.show_zoom(window, cx),
            ZoomIn | ZoomOut | ZoomReset => {
                let Some(percent) = self.page.zoom_target(command) else {
                    return;
                };
                self.page.zoom = percent;
                self.perform(Action::Zoom(self.page.zoom_factor()));
                self.show_zoom(window, cx);
            }
        }
        cx.notify();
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
        let modifiers = event.keystroke.modifiers;
        if modifiers.platform
            || modifiers.alt
            || modifiers.control
            || modifiers.shift
            || controls.editing && controls.address.read(cx).is_composing()
            || controls.find.visible && controls.find_input.read(cx).is_composing()
        {
            return;
        }
        if key == "escape" && controls.show_downloads {
            controls.show_downloads = false;
        } else if key == "escape"
            && controls.zoom_popover.is_some()
            && controls.suggestions.items.is_empty()
        {
            controls.zoom_popover = None;
        } else if controls.editing {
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
        } else if matches!(key, "escape" | "enter")
            && let Some(viewport) = &mut controls.viewport
            && viewport.focused(window, cx)
        {
            if viewport.composing(cx) {
                return;
            }
            if key == "enter" {
                self.apply_dimensions(false, window, cx);
            } else {
                viewport.revert(window, cx);
                self.focus_page(window, cx);
            }
            window.prevent_default();
        } else if key == "escape" && controls.find.visible {
            self.command(Command::CloseFind, window, cx);
        } else if key == "escape" && self.can_execute(Command::Stop) {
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
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(c) = &mut self.controls else { return };
        match event {
            InputEvent::Change if !field.read(cx).is_composing() => {
                c.find.query = field.read(cx).value().to_string();
                self.run_find(0);
            }
            InputEvent::PressEnter { shift, .. }
                if c.find.visible && !field.read(cx).is_composing() =>
            {
                let command = if *shift {
                    Command::Previous
                } else {
                    Command::Next
                };
                self.command(command, window, cx);
                return;
            }
            _ => return,
        }
        cx.notify();
    }

    pub(super) fn run_find(&mut self, step: i8) {
        let (Some(c), Some(session)) = (&mut self.controls, &self.session) else {
            return;
        };
        let (revision, script) = c.find.request(step);
        session
            .view
            .evaluate(crate::platform::Query::Find, revision, &script);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{KeyContext, Keymap, Keystroke};

    gpui::actions!(desktop_browser_tests, [Reopen, Palette]);

    #[test]
    fn reopen_keeps_the_desktop_binding_after_the_webkit_reservation() {
        let contexts = ["Desktop", "BrowserPane"].map(|name| KeyContext::parse(name).unwrap());
        for (mac, shortcut, other) in [
            (true, "cmd-shift-t", "ctrl-shift-t"),
            (false, "ctrl-shift-t", "cmd-shift-t"),
        ] {
            let mut map = Keymap::new(vec![KeyBinding::new(shortcut, Reopen, Some("Desktop"))]);
            map.add_bindings(bindings(mac));
            let resolve = |key, stack: &[KeyContext]| {
                map.bindings_for_input(&[Keystroke::parse(key).unwrap()], stack)
                    .0
            };
            let matches = resolve(shortcut, &contexts);
            assert_eq!(matches.len(), if mac { 2 } else { 1 });
            if mac {
                assert!(matches[0].action().partial_eq(&PassToDesktop));
            }
            assert!(matches.last().unwrap().action().partial_eq(&Reopen));
            assert!(
                resolve(shortcut, &contexts[..1])[0]
                    .action()
                    .partial_eq(&Reopen)
            );
            assert!(resolve(shortcut, &contexts[1..]).is_empty());
            for key in [other, "cmd-t", "ctrl-t", "cmd-alt-shift-t"] {
                assert!(resolve(key, &contexts).is_empty(), "{key}");
            }
        }
    }

    #[test]
    fn both_palette_chords_leave_webkit_only_when_the_desktop_owns_the_pane() {
        let contexts = ["Desktop", "BrowserPane"].map(|name| KeyContext::parse(name).unwrap());
        for key in ["cmd-k", "cmd-shift-k"] {
            let mut map = Keymap::new(vec![KeyBinding::new(key, Palette, Some("Desktop"))]);
            map.add_bindings(bindings(true));
            let stroke = [Keystroke::parse(key).unwrap()];
            let matches = map.bindings_for_input(&stroke, &contexts).0;
            assert_eq!(matches.len(), 2);
            assert!(matches[0].action().partial_eq(&PassToDesktop));
            assert!(matches[1].action().partial_eq(&Palette));
            assert!(map.bindings_for_input(&stroke, &contexts[1..]).0.is_empty());
        }
    }

    #[test]
    fn shortcut_map_reserves_browser_commands_with_their_native_modifiers() {
        let mac = cfg!(target_os = "macos");
        let bindings = bindings(mac);
        for (key, alt, shift, expected) in [
            ("l", false, false, Command::Location),
            ("f", false, false, Command::Find),
            (if mac { "[" } else { "left" }, !mac, false, Command::Back),
            (
                if mac { "]" } else { "right" },
                !mac,
                false,
                Command::Forward,
            ),
            ("=", false, false, Command::ZoomIn),
            ("+", false, true, Command::ZoomIn),
            ("-", false, false, Command::ZoomOut),
            ("0", false, false, Command::ZoomReset),
            ("r", false, true, Command::HardReload),
            ("i", mac, !mac, Command::DeveloperTools),
        ] {
            let binding = bindings
                .iter()
                .find(|binding| {
                    let stroke = &binding.keystrokes()[0];
                    let modifiers = stroke.modifiers();
                    stroke.key() == key
                        && modifiers.platform == mac
                        && modifiers.control == (!mac && !alt)
                        && modifiers.alt == alt
                        && modifiers.shift == shift
                })
                .unwrap();
            assert!(binding.action().as_any().downcast_ref::<Command>() == Some(&expected));
        }
    }
}
