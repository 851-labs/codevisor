use super::{Event, Events};
use crate::{
    commands::Command,
    platform::keys::{self, Shortcut},
};
use gtk::{
    gdk::{self, ModifierType},
    glib,
    prelude::*,
};

pub(super) fn install(
    host: &gtk::Window,
    events: &Events,
    focus_host: impl Fn(&gtk::Window) + 'static,
) {
    let events = events.clone();
    host.connect_key_press_event(move |host, key| {
        dispatch(&events, key.keyval(), key.state(), || focus_host(host))
    });
}

fn dispatch(
    events: &Events,
    key: gdk::keys::Key,
    state: ModifierType,
    focus_host: impl FnOnce(),
) -> glib::Propagation {
    let Some(command) = shortcut(key, state, events.plugin.is_some(), events.is_preview()) else {
        if events.is_preview() && browser_control(key, state) {
            return glib::Propagation::Stop;
        }
        return glib::Propagation::Proceed;
    };
    if matches!(
        command,
        Shortcut::Desktop(_) | Shortcut::Browser(Command::Location | Command::Find)
    ) {
        focus_host();
    }
    events.send(Event::Key(command));
    glib::Propagation::Stop
}

fn browser_control(key: gdk::keys::Key, state: ModifierType) -> bool {
    use gdk::keys::constants as symbol;

    if matches!(key, symbol::F5 | symbol::F12) {
        return true;
    }
    if !state.contains(ModifierType::CONTROL_MASK) {
        return false;
    }
    match key.to_lower() {
        symbol::p | symbol::r | symbol::s | symbol::u => true,
        symbol::i | symbol::c => state.contains(ModifierType::SHIFT_MASK),
        _ => false,
    }
}

fn shortcut(
    key: gdk::keys::Key,
    state: ModifierType,
    plugin: bool,
    preview: bool,
) -> Option<Shortcut> {
    if state.intersects(
        ModifierType::SUPER_MASK
            | ModifierType::META_MASK
            | ModifierType::HYPER_MASK
            | ModifierType::MOD4_MASK
            | ModifierType::MOD5_MASK,
    ) {
        return None;
    }
    let name = key.name()?.to_ascii_lowercase();
    let value = match name.as_str() {
        "equal" => "=",
        "plus" | "kp_add" => "+",
        "minus" | "kp_subtract" => "-",
        "kp_0" => "0",
        "comma" => ",",
        "bracketleft" | "braceleft" => "[",
        "bracketright" | "braceright" => "]",
        "page_up" | "prior" | "kp_page_up" | "kp_prior" => "pageup",
        "page_down" | "next" | "kp_page_down" | "kp_next" => "pagedown",
        other => other,
    };
    let control = state.contains(ModifierType::CONTROL_MASK);
    let alt = state.contains(ModifierType::MOD1_MASK);
    let shift = state.contains(ModifierType::SHIFT_MASK);
    if preview {
        return keys::preview_shortcut(value, control, alt, shift);
    }
    keys::shortcut(value, control, alt, shift, plugin)
}

#[cfg(test)]
mod tests {
    use super::*;
    use gdk::keys::constants as key;

    #[test]
    fn linux_page_keys_reach_the_host_from_browsers_plugins_and_previews() {
        let control = ModifierType::CONTROL_MASK;
        let alt = ModifierType::MOD1_MASK;
        let shift = ModifierType::SHIFT_MASK;
        for (symbol, name) in [
            (key::Page_Up, "pageup"),
            (key::Page_Down, "pagedown"),
            (key::KP_Page_Up, "pageup"),
            (key::KP_Page_Down, "pagedown"),
        ] {
            for (plugin, preview) in [(false, false), (true, false), (false, true)] {
                for extra in [shift, alt] {
                    let Some(Shortcut::Desktop(stroke)) =
                        shortcut(symbol, control | extra, plugin, preview)
                    else {
                        panic!("unhandled {symbol:?}");
                    };
                    assert_eq!(stroke.key, name);
                    assert!(stroke.modifiers.control);
                    assert_eq!(stroke.modifiers.shift, extra == shift);
                    assert_eq!(stroke.modifiers.alt, extra == alt);
                }
                for state in [
                    ModifierType::empty(),
                    control,
                    shift,
                    alt,
                    control | alt | shift,
                    control | alt | ModifierType::MOD5_MASK,
                ] {
                    assert!(shortcut(symbol, state, plugin, preview).is_none());
                }
            }
        }
    }

    #[test]
    fn gtk_accelerators_target_the_owner_and_leave_page_input_alone() {
        let (sender, receiver) = async_channel::unbounded();
        let events = Events {
            sender,
            plugin: None,
            password: None,
            preview: None,
            popup: None,
        };
        let control = ModifierType::CONTROL_MASK;
        let locked = control | ModifierType::LOCK_MASK | ModifierType::MOD2_MASK;
        let mut focused = 0;
        let mut press = |key, state| dispatch(&events, key, state, || focused += 1);
        assert!(press(key::L, locked).is_stop());
        assert!(matches!(
            receiver.try_recv(),
            Ok(Event::Key(Shortcut::Browser(Command::Location)))
        ));
        assert!(press(key::f, control).is_stop());
        assert!(matches!(
            receiver.try_recv(),
            Ok(Event::Key(Shortcut::Browser(Command::Find)))
        ));
        assert!(press(key::w, control).is_stop());
        assert!(
            matches!(receiver.try_recv(), Ok(Event::Key(Shortcut::Desktop(stroke))) if stroke.key == "w")
        );
        assert_eq!(focused, 3);

        let press =
            |key, state| dispatch(&events, key, state, || panic!("unexpected focus change"));
        assert!(press(key::KP_Add, control).is_stop());
        assert!(matches!(
            receiver.try_recv(),
            Ok(Event::Key(Shortcut::Browser(Command::ZoomIn)))
        ));
        for (symbol, state) in [
            (key::l, ModifierType::empty()),
            (key::f, control | ModifierType::SUPER_MASK),
            (key::bracketright, control | ModifierType::MOD5_MASK),
            (key::v, control),
        ] {
            assert!(press(symbol, state).is_proceed());
        }
        assert!(receiver.is_empty());
        assert!(shortcut(key::l, control, true, false).is_none());
        assert!(shortcut(key::f, control, true, false).is_none());
    }

    #[test]
    fn preview_accelerators_return_focus_to_the_editor_and_leave_copy_in_webkit() {
        let (sender, receiver) = async_channel::unbounded();
        let events = Events::new(
            sender,
            &crate::platform::Config::Preview(crate::platform::Preview::Html),
        );
        let control = ModifierType::CONTROL_MASK;
        let shift = ModifierType::SHIFT_MASK;
        for (key, state, expected) in [
            (key::M, control | shift | ModifierType::LOCK_MASK, "m"),
            (key::f, control, "f"),
            (key::s, control, "s"),
            (key::Escape, ModifierType::empty(), "escape"),
            (key::w, control, "w"),
        ] {
            let mut focused = false;
            assert!(dispatch(&events, key, state, || focused = true).is_stop());
            assert!(focused);
            let Ok(Event::Key(Shortcut::Desktop(stroke))) = receiver.try_recv() else {
                panic!("missing editor shortcut");
            };
            assert_eq!(stroke.key, expected);
            assert_eq!(stroke.modifiers.control, state.contains(control));
            assert_eq!(stroke.modifiers.shift, state.contains(shift));
        }
        let press =
            |key, state| dispatch(&events, key, state, || panic!("unexpected focus change"));
        assert!(press(key::c, control).is_proceed());
        assert!(press(key::F12, ModifierType::empty()).is_stop());
        assert!(press(key::I, control | shift).is_stop());
        assert!(press(key::S, control | shift).is_stop());
        assert!(receiver.is_empty());
    }
}
