//! Login items belong to this installation, never to a profile or a server.
mod view;
pub(super) use view::OpenAtLogin;

#[cfg(any(target_os = "linux", test))]
mod linux;
#[cfg(any(target_os = "macos", test))]
mod macos;
#[cfg(any(windows, test))]
mod windows;

#[cfg(target_os = "linux")]
use linux as platform;
#[cfg(target_os = "macos")]
use macos as platform;
#[cfg(windows)]
use windows as platform;

use std::{env, io, path::Path};

const DEVELOPMENT: &str =
    "Unavailable in development. Install Codevisor Rust Alpha to enable Open at login.";
const NAME: &str = "Codevisor Rust Alpha";
#[cfg(any(target_os = "linux", target_os = "macos", test))]
const IDENTIFIER: &str = "com.851labs.Codevisor.Rust.Alpha";
#[cfg(any(target_os = "linux", windows, test))]
const CONFLICT: &str = "A different startup entry uses this name. It has been left unchanged.";
const READ_ERROR: &str = "Couldn’t check Open at login. Check your system settings.";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Status {
    Registered(bool),
    #[cfg(any(target_os = "macos", test))]
    NeedsApproval,
    Unavailable(&'static str),
}

trait Service {
    fn status(&self) -> io::Result<Status>;
    fn set(&mut self, enabled: bool) -> io::Result<()>;
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Request {
    Refresh,
    Set(bool),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum State {
    Ineligible(&'static str),
    Checking,
    Changing(bool),
    Current(Status),
    ChangeFailed(bool),
}

impl Request {
    fn run(self) -> State {
        let Ok(executable) = env::current_exe() else {
            return State::Current(Status::Unavailable(READ_ERROR));
        };
        let worktree = env::var_os("CODEVISOR_DESKTOP_WORKTREE").is_some();
        if !can_install(&executable, cfg!(debug_assertions), worktree) {
            return State::Ineligible(DEVELOPMENT);
        }
        if env::var_os("CODEVISOR_DESKTOP_DATA").is_some() {
            return State::Ineligible("Open at login requires the default Rust Alpha profile.");
        }

        #[cfg(any(target_os = "macos", target_os = "linux", windows))]
        return platform::run(self, &executable);

        #[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
        State::Ineligible("Open at login isn’t available on this system.")
    }

    fn apply(self, service: &mut impl Service) -> State {
        let before = service.status().unwrap_or(Status::Unavailable(READ_ERROR));
        let (Self::Set(target), Status::Registered(enabled)) = (self, before) else {
            return State::Current(before);
        };
        if target == enabled {
            return State::Current(before);
        }

        let change = service.set(target);
        match service.status() {
            Ok(Status::Registered(actual)) if change.is_err() || actual != target => {
                State::ChangeFailed(actual)
            }
            Ok(status) => State::Current(status),
            Err(_) => State::Current(Status::Unavailable(READ_ERROR)),
        }
    }
}

// The launcher also builds release binaries. A release profile alone doesn't imply an installation.
fn can_install(executable: &Path, debug: bool, worktree: bool) -> bool {
    const STAGING: &[&str] = &[
        "target",
        "debug",
        "release",
        ".artifacts",
        "AppTranslocation",
    ];
    if debug || worktree || !executable.is_absolute() {
        return false;
    }
    !executable.components().any(|part| {
        STAGING.iter().any(|dir| {
            part.as_os_str()
                .eq_ignore_ascii_case(std::ffi::OsStr::new(dir))
        })
    })
}

#[cfg(test)]
mod tests;
