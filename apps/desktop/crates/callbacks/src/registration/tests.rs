use super::*;
use crate::tests::{PROFILE, bundled};

#[test]
fn registration_does_not_replace_an_owner_or_clean_up_a_foreign_handler() {
    for action in [Action::Register, Action::Unregister] {
        let err = Registration::Conflict.needs_change(action).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::AlreadyExists);
    }
    for (state, action, changed) in [
        (Registration::Available, Action::Inspect, false),
        (Registration::Registered, Action::Inspect, false),
        (Registration::Conflict, Action::Inspect, false),
        (Registration::Registered, Action::Register, false),
        (Registration::Available, Action::Unregister, false),
        (Registration::Registered, Action::Unregister, true),
        (Registration::Available, Action::Register, true),
    ] {
        assert_eq!(state.needs_change(action).unwrap(), changed);
    }
}

#[test]
fn commands_quote_the_executable_and_expose_only_an_opaque_profile_id() {
    let target = bundled();
    let root = if cfg!(windows) {
        r"C:\Program Files"
    } else {
        "/opt/Codevisor Rust"
    };
    let exe = Path::new(root).join("desktop");
    let win = target.windows_command(&exe).unwrap();
    let linux = target.linux_command(&exe).unwrap();
    let profile = if cfg!(windows) {
        "336aa78bddb3cff4fc92ac936a69663e"
    } else {
        "8c4a2bea913df717099acdf0cd72607c"
    };
    let expected = format!(
        r#""{}" --codevisor-callback codevisor-dev-d45f39c0ae {profile}"#,
        exe.display()
    );
    assert_eq!(win, format!(r#"{expected} "%1""#));
    assert_eq!(linux, expected.replace('\\', "\\\\"));
    assert!(!win.contains(PROFILE));
    assert!(!linux.contains(PROFILE));
    for suffix in ["bad\nExec=other", "bad\rentry", "bad\0path"] {
        assert!(target.windows_command(&exe.join(suffix)).is_err());
        assert!(target.linux_command(&exe.join(suffix)).is_err());
    }
    assert!(target.windows_command(&exe.join("%1")).is_err());
    assert!(target.windows_command(&exe.join("quote\"")).is_err());
    let special = target.linux_command(&exe.join(r#"a%u"$`"#)).unwrap();
    assert!(special.contains(r#"a%%u\"\$\`"#));
}
