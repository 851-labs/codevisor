use super::{Action, Registration};
use crate::Callbacks;
use gio::{AppInfo, AppInfoCreateFlags, prelude::AppInfoExt};
use std::{
    env, io, os::linux::net::SocketAddrExt, os::unix::net::SocketAddr, os::unix::net::UnixDatagram,
};

pub(super) fn apply(target: &Callbacks, action: Action) -> io::Result<Registration> {
    let _lock = (action != Action::Inspect)
        .then(|| registration_lock(&target.scheme))
        .transpose()?;
    let command = target.linux_command(&env::current_exe()?)?;
    let name = format!("Codevisor Rust Alpha ({})", target.scheme);
    let mime = format!("x-scheme-handler/{}", target.scheme);
    let app =
        AppInfo::create_from_commandline(&command, Some(&name), AppInfoCreateFlags::SUPPORTS_URIS)
            .map_err(|_| failure())?;

    let default = AppInfo::default_for_uri_scheme(&target.scheme);
    let handlers = AppInfo::all_for_type(&mime);
    let owned = |other: &AppInfo| owns(&app, other, &mime);
    let current = default.iter().chain(&handlers).find(|other| owned(other));
    let state = if default.as_ref().is_some_and(owned)
        || action == Action::Unregister && current.is_some()
    {
        Registration::Registered
    } else if default.is_some() || !handlers.is_empty() {
        Registration::Conflict
    } else {
        Registration::Available
    };
    if !state.needs_change(action)? {
        return Ok(state);
    }

    if action == Action::Register {
        app.set_as_default_for_type(&mime).map_err(|_| {
            if app.can_delete() {
                app.delete();
            }
            failure()
        })?;
        return Ok(Registration::Registered);
    }
    if !current.is_some_and(AppInfoExt::delete) {
        return Err(failure());
    }
    Ok(Registration::Available)
}

fn registration_lock(scheme: &str) -> io::Result<UnixDatagram> {
    let uid = rustix::process::geteuid().as_raw();
    let name = format!("Codevisor.Rust.registration.{scheme}.{uid}");
    UnixDatagram::bind_addr(&SocketAddr::from_abstract_name(name)?)
}

fn owns(expected: &AppInfo, other: &AppInfo, mime: &str) -> bool {
    let (Some(command), Some(existing)) = (expected.commandline(), other.commandline()) else {
        return false;
    };
    other.can_delete()
        && other.name() == expected.name()
        && command.as_os_str() == existing.as_os_str()
        && other
            .supported_types()
            .iter()
            .all(|kind| kind.as_str() == mime)
}

fn failure() -> io::Error {
    io::Error::other("Could not update the desktop callback handler")
}
