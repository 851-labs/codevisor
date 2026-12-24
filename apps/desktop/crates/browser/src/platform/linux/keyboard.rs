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
    let Some(command) = shortcut(key, state, events.plugin.is_some()) else {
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

fn shortcut(key: gdk::keys::Key, state: ModifierType, plugin: bool) -> Option<Shortcut> {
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
        other => other,
    };
    keys::shortcut(
        value,
        state.contains(ModifierType::CONTROL_MASK),
        state.contains(ModifierType::MOD1_MASK),
        state.contains(ModifierType::SHIFT_MASK),
        plugin,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use gdk::keys::constants as key;

    #[test]
    fn gtk_accelerators_target_the_owner_and_leave_page_input_alone() {
        let (sender, receiver) = async_channel::unbounded();
        let events = Events {
            sender,
            plugin: None,
            password: None,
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
        assert!(shortcut(key::l, control, true).is_none());
        assert!(shortcut(key::f, control, true).is_none());
    }
}
