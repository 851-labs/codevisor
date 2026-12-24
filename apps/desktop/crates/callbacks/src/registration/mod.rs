#[cfg(target_os = "linux")]
#[path = "linux.rs"]
mod native;
#[cfg(windows)]
#[path = "windows.rs"]
mod native;

use crate::{Callbacks, FLAG, invalid};
use std::{io, path::Path};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Registration {
    Available,
    Registered,
    Conflict,
}

#[derive(Clone, Copy, PartialEq)]
enum Action {
    Inspect,
    Register,
    Unregister,
}

#[cfg(any(target_os = "linux", windows))]
impl Callbacks {
    pub fn registration(&self) -> io::Result<Registration> {
        native::apply(self, Action::Inspect)
    }

    pub fn register(&self) -> io::Result<()> {
        native::apply(self, Action::Register).map(drop)
    }

    pub fn unregister(&self) -> io::Result<()> {
        native::apply(self, Action::Unregister).map(drop)
    }
}

impl Registration {
    fn needs_change(self, action: Action) -> io::Result<bool> {
        match (self, action) {
            (_, Action::Inspect) => Ok(false),
            (Self::Conflict, _) => Err(conflict()),
            (Self::Available, Action::Register) | (Self::Registered, Action::Unregister) => {
                Ok(true)
            }
            _ => Ok(false),
        }
    }
}

fn conflict() -> io::Error {
    io::Error::new(
        io::ErrorKind::AlreadyExists,
        "Another handler owns this callback scheme",
    )
}

impl Callbacks {
    fn arguments(&self) -> String {
        format!("{FLAG} {} {}", self.scheme, self.profile)
    }

    #[cfg(any(windows, test))]
    fn windows_command(&self, path: &Path) -> io::Result<String> {
        let exe = executable(path)?;
        if exe.contains(['"', '%']) {
            return Err(invalid());
        }
        Ok(format!(r#""{exe}" {} "%1""#, self.arguments()))
    }

    #[cfg(any(target_os = "linux", test))]
    fn linux_command(&self, path: &Path) -> io::Result<String> {
        let mut quoted = String::from("\"");
        for ch in executable(path)?.chars() {
            match ch {
                '"' | '\\' | '$' | '`' => quoted.push('\\'),
                '%' => quoted.push('%'),
                _ => {}
            }
            quoted.push(ch);
        }
        Ok(format!("{quoted}\" {}", self.arguments()))
    }
}

fn executable(path: &Path) -> io::Result<&str> {
    path.to_str()
        .filter(|s| path.is_absolute() && !s.chars().any(char::is_control))
        .ok_or_else(invalid)
}

#[cfg(test)]
mod tests;
