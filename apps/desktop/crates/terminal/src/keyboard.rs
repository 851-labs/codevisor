pub(super) mod configured;
mod encode;
mod platform;

use alacritty_terminal::{grid::Scroll, term::TermMode};
use gpui::{
    App, Context, Global, KeyBinding, KeyDownEvent, KeyUpEvent, Keystroke, Modifiers,
    ModifiersChangedEvent, NoAction, Window, actions,
};
use gpui_component::input;

use crate::{
    TerminalPane,
    engine::Command,
    screen::{Local, Prompt},
    selection::Adjustment,
    settings::OptionSide,
};
use encode::{encode, modifier_bits};
use platform::{Platform, option_side};

actions!(terminal, [Clear, PasteSelection]);

#[derive(gpui::Action, Clone, Copy, PartialEq, Eq)]
#[action(namespace = terminal, no_json)]
pub(super) enum Zoom {
    In,
    Out,
    Reset,
}

impl TerminalPane {
    pub(super) fn zoom(&mut self, action: &Zoom, _: &mut Window, cx: &mut Context<Self>) {
        let size = match action {
            Zoom::In => self.font_size + 1.,
            Zoom::Out => self.font_size - 1.,
            Zoom::Reset => crate::paint::FONT_SIZE,
        };
        self.set_size(size, cx);
    }

    fn set_size(&mut self, size: f32, cx: &mut Context<Self>) {
        self.font_size = size.clamp(1., 255.);
        self.pointer = Default::default();
        cx.notify();
    }
}

struct TerminalBindings;
impl Global for TerminalBindings {}

pub(super) fn register(cx: &mut App) {
    if !cx.has_global::<TerminalBindings>() {
        cx.bind_keys(bindings(cfg!(target_os = "macos")));
        cx.set_global(TerminalBindings);
    }
}

fn bindings(mac: bool) -> Vec<KeyBinding> {
    let context = Some("Terminal");
    let mut keys = vec![
        KeyBinding::new("tab", NoAction, context),
        KeyBinding::new("shift-tab", NoAction, context),
        KeyBinding::new(if mac { "cmd-k" } else { "ctrl-shift-k" }, Clear, context),
        KeyBinding::new(
            if mac { "cmd-c" } else { "ctrl-shift-c" },
            input::Copy,
            context,
        ),
        KeyBinding::new(
            if mac { "cmd-v" } else { "ctrl-shift-v" },
            input::Paste,
            context,
        ),
        KeyBinding::new(
            if mac { "cmd-shift-v" } else { "shift-insert" },
            PasteSelection,
            context,
        ),
        KeyBinding::new(
            if mac { "cmd-a" } else { "ctrl-shift-a" },
            input::SelectAll,
            context,
        ),
    ];
    for (apple, other, action) in [
        ("cmd-=", "ctrl-=", Zoom::In),
        ("cmd-+", "ctrl-+", Zoom::In),
        ("cmd-shift-=", "ctrl-shift-=", Zoom::In),
        ("cmd--", "ctrl--", Zoom::Out),
        ("cmd-0", "ctrl-0", Zoom::Reset),
    ] {
        keys.push(KeyBinding::new(
            if mac { apple } else { other },
            action,
            context,
        ));
    }
    if !mac {
        keys.extend([
            KeyBinding::new("ctrl-c", NoAction, context),
            KeyBinding::new("ctrl-insert", input::Copy, context),
        ]);
    }
    keys
}

#[derive(Clone, Copy, PartialEq)]
enum Phase {
    Press,
    Repeat,
    Release,
}

#[derive(Default)]
pub(super) struct Keyboard {
    pressed: Vec<Keystroke>,
    modifiers: u8,
    reported: u8,
    reported_option: Option<OptionSide>,
}

fn prefers_text(event: &KeyDownEvent) -> bool {
    let key = &event.keystroke;
    event.prefer_character_input || (key.is_ime_in_progress() && key.key.chars().count() == 1)
}

impl Keyboard {
    fn modifiers(
        &mut self,
        mods: Modifiers,
        caps: bool,
        mode: TermMode,
        option: Option<OptionSide>,
    ) -> Option<String> {
        use std::fmt::Write;
        const ALT: u8 = 2;

        let bits = modifier_bits(mods, caps);
        let changed = self.modifiers ^ bits;
        self.modifiers = bits;
        if !mode.contains(TermMode::REPORT_ALL_KEYS_AS_ESC) {
            self.reported = 0;
            self.reported_option = None;
            return None;
        }
        if changed & ALT != 0 && mods.alt {
            self.reported_option = option;
        }
        let alt = if self.reported_option == Some(OptionSide::Right) {
            57449
        } else {
            57443
        };
        if !mods.alt {
            self.reported_option = None;
        }
        let mut data = String::new();
        for (mask, key) in [(1, 57441), (4, 57442), (ALT, alt), (8, 57444), (64, 57358)] {
            if changed & mask == 0 {
                continue;
            }
            if bits & mask != 0 {
                self.reported |= mask;
                let _ = write!(data, "\x1b[{key};{}u", bits + 1);
            } else if self.reported & mask != 0 {
                self.reported &= !mask;
                if mode.contains(TermMode::REPORT_EVENT_TYPES) {
                    let _ = write!(data, "\x1b[{key};{}:3u", bits + 1);
                }
            }
        }
        (!data.is_empty()).then_some(data)
    }

    pub(super) fn release_all(&mut self, mode: TermMode) -> Option<String> {
        let caps = self.modifiers & 64 != 0;
        let mut data = String::new();
        for key in self.pressed.drain(..) {
            if let Some(release) = encode(&key, mode, Phase::Release, caps) {
                data.push_str(&release);
            }
        }
        if let Some(modifiers) = self.modifiers(Modifiers::none(), caps, mode, None) {
            data.push_str(&modifiers);
        }
        (!data.is_empty()).then_some(data)
    }

    fn route(
        &mut self,
        event: &KeyDownEvent,
        mode: TermMode,
        platform: Platform,
        selected: bool,
    ) -> Option<Command> {
        let key = &event.keystroke;
        if prefers_text(event) {
            return None;
        }
        if let Some(action) = shortcut(key, matches!(platform, Platform::Mac { .. }), selected) {
            return Some(action);
        }
        self.raw_key(event, mode, platform)
    }

    fn raw_key(
        &mut self,
        event: &KeyDownEvent,
        mode: TermMode,
        platform: Platform,
    ) -> Option<Command> {
        let key = &event.keystroke;
        if key.modifiers.platform {
            return None;
        }
        let phase = if event.is_held {
            Phase::Repeat
        } else {
            Phase::Press
        };
        let translated = platform.translate(key, mode)?;
        self.press(&translated, mode, phase).map(Command::Input)
    }

    fn press(&mut self, key: &Keystroke, mode: TermMode, phase: Phase) -> Option<String> {
        let text = encode(key, mode, phase, self.modifiers & 64 != 0);
        if mode.contains(TermMode::REPORT_EVENT_TYPES)
            && (text.is_some() || key.key_char.is_some())
            && !self.pressed.iter().any(|pressed| pressed.key == key.key)
        {
            self.pressed.push(key.clone());
        }
        text
    }

    fn release(&mut self, key: &Keystroke, mode: TermMode) -> Option<String> {
        let index = self
            .pressed
            .iter()
            .position(|pressed| pressed.key == key.key)?;
        let mut pressed = self.pressed.swap_remove(index);
        pressed.modifiers = key.modifiers;
        encode(&pressed, mode, Phase::Release, self.modifiers & 64 != 0)
    }
}

impl TerminalPane {
    pub(super) fn modifiers_changed(
        &mut self,
        event: &ModifiersChangedEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        cx.notify();
        if !self.focused(window) || !self.ime.text.is_empty() {
            return;
        }
        let mode = self.mode();
        let side = if mode.contains(TermMode::REPORT_ALL_KEYS_AS_ESC) && event.modifiers.alt {
            option_side(cx)
        } else {
            None
        };
        if let Some(data) = self
            .keyboard
            .modifiers(event.modifiers, event.capslock.on, mode, side)
        {
            self.command(Command::KeyReport(data));
        }
    }

    pub(super) fn release_keys(&mut self) {
        if let Some(data) = self.keyboard.release_all(self.mode()) {
            self.command(Command::KeyReport(data));
        }
    }

    pub(super) fn sync_modifiers(&mut self, window: &Window) {
        self.keyboard.modifiers = modifier_bits(window.modifiers(), window.capslock().on);
    }

    pub(super) fn key_down(
        &mut self,
        event: &KeyDownEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.focused(window) || !self.ime.text.is_empty() {
            return;
        }
        self.bell = false;
        let selected = self.screen.as_ref().is_some_and(|s| s.selection.is_some());
        let platform = Platform::current(&self.settings, event.keystroke.modifiers, cx);
        let command = match self.configured_key(event, selected, window, cx) {
            configured::Route::Consumed => {
                cx.stop_propagation();
                return;
            }
            configured::Route::Raw => self.keyboard.raw_key(event, self.mode(), platform),
            configured::Route::Default => {
                self.keyboard.route(event, self.mode(), platform, selected)
            }
        };
        let Some(command) = command else {
            return;
        };
        match command {
            Command::Input(data) => self.input(data),
            Command::Local(Local::Adjust(adjustment)) => self.select(Local::Adjust(adjustment)),
            _ => self.command(command),
        }
        cx.stop_propagation();
    }

    pub(super) fn key_up(
        &mut self,
        event: &KeyUpEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if let Some(text) = self.keyboard.release(&event.keystroke, self.mode())
            && self.focused(window)
        {
            self.command(Command::KeyReport(text));
            cx.stop_propagation();
        }
    }
}

fn shortcut(key: &Keystroke, mac: bool, selected: bool) -> Option<Command> {
    let m = key.modifiers;
    let name = key.key.as_str();
    if selected && m == Modifiers::shift() {
        let adjustment = match name {
            "left" => Adjustment::Left,
            "right" => Adjustment::Right,
            "up" => Adjustment::Up,
            "down" => Adjustment::Down,
            "pageup" if mac => Adjustment::PageUp,
            "pagedown" if mac => Adjustment::PageDown,
            "home" if mac => Adjustment::Home,
            "end" if mac => Adjustment::End,
            _ => return scroll_shortcut(key, mac),
        };
        return Some(Command::Local(Local::Adjust(adjustment)));
    }
    let prompt = if mac {
        m == Modifiers::command() || m == Modifiers::command_shift()
    } else {
        m == Modifiers::control_shift()
    };
    if prompt {
        match name {
            "up" => return Some(Command::Local(Local::Prompt(Prompt::Previous, 1))),
            "down" => return Some(Command::Local(Local::Prompt(Prompt::Next, 1))),
            _ => {}
        }
    }
    if mac && m == Modifiers::alt() {
        return match name {
            "left" => Some(Command::Input("\x1bb".into())),
            "right" => Some(Command::Input("\x1bf".into())),
            _ => None,
        };
    }
    if mac && m == Modifiers::command() {
        match name {
            "left" => return Some(Command::Input("\x01".into())),
            "right" => return Some(Command::Input("\x05".into())),
            "backspace" => return Some(Command::Input("\x15".into())),
            "j" if selected => return Some(Command::Local(Local::ScrollToSelection)),
            _ => {}
        }
    }
    scroll_shortcut(key, mac)
}

fn scroll_shortcut(key: &Keystroke, mac: bool) -> Option<Command> {
    let scroll = if mac {
        Modifiers::command()
    } else {
        Modifiers::shift()
    };
    if key.modifiers != scroll {
        return None;
    }
    let direction = match key.key.as_str() {
        "pageup" => Scroll::PageUp,
        "pagedown" => Scroll::PageDown,
        "home" => Scroll::Top,
        "end" => Scroll::Bottom,
        _ => return None,
    };
    Some(Command::Local(Local::Scroll(direction)))
}

#[cfg(test)]
mod tests;
