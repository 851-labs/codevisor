use super::NAME;

struct RunValue {
    key: &'static str,
    name: &'static str,
    command: String,
}

impl RunValue {
    fn for_executable(path: &str) -> Option<Self> {
        // Shell startup accepts a command of at most 260 UTF-16 units, including quotes.
        let path = path.strip_prefix(r"\\?\").unwrap_or(path);
        let [drive, b':', b'\\', ..] = path.as_bytes() else {
            return None;
        };
        let (directory, binary) = path.rsplit_once('\\')?;
        let folder = directory.rsplit('\\').next()?;
        if !drive.is_ascii_alphabetic()
            || !folder.eq_ignore_ascii_case(NAME)
            || !binary.eq_ignore_ascii_case("codevisor-desktop.exe")
            || path.contains('"')
            || path.chars().any(char::is_control)
        {
            return None;
        }

        let command = format!("\"{path}\"");
        (command.encode_utf16().count() <= 260).then_some(Self {
            key: r"Software\Microsoft\Windows\CurrentVersion\Run",
            name: NAME,
            command,
        })
    }
}

#[cfg(windows)]
mod registry {
    use super::RunValue;
    use crate::login::{CONFLICT, Request, Service, State, Status};
    use std::{io, path::Path};
    use winreg::{
        RegKey,
        enums::{HKEY_CURRENT_USER, KEY_QUERY_VALUE, KEY_SET_VALUE},
        types::ToRegValue,
    };

    pub(in crate::login) fn run(request: Request, executable: &Path) -> State {
        let Some(mut value) = executable.to_str().and_then(RunValue::for_executable) else {
            return State::Ineligible(
                "Install codevisor-desktop.exe in a Codevisor Rust Alpha folder on a local drive to enable Open at login.",
            );
        };
        request.apply(&mut value)
    }

    impl Service for RunValue {
        fn status(&self) -> io::Result<Status> {
            let result = RegKey::predef(HKEY_CURRENT_USER)
                .open_subkey_with_flags(self.key, KEY_QUERY_VALUE)
                .and_then(|key| key.get_raw_value(self.name));
            match result {
                Ok(value) if value == self.command.to_reg_value() => Ok(Status::Registered(true)),
                Ok(_) => Ok(Status::Unavailable(CONFLICT)),
                Err(error) if error.kind() == io::ErrorKind::NotFound => {
                    Ok(Status::Registered(false))
                }
                Err(error) => Err(error),
            }
        }

        fn set(&mut self, enabled: bool) -> io::Result<()> {
            let user = RegKey::predef(HKEY_CURRENT_USER);
            if enabled {
                let (key, _) = user.create_subkey_with_flags(self.key, KEY_SET_VALUE)?;
                key.set_value(self.name, &self.command)
            } else {
                let key = user.open_subkey_with_flags(self.key, KEY_SET_VALUE)?;
                key.delete_value(self.name)
            }
        }
    }
}

#[cfg(windows)]
pub(super) use registry::run;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn startup_value_contains_only_the_quoted_alpha_executable() {
        let value = RunValue::for_executable(
            r"\\?\C:\Program Files\Codevisor Rust Alpha\codevisor-desktop.exe",
        )
        .unwrap();
        assert_eq!(value.name, "Codevisor Rust Alpha");
        assert_eq!(value.key, r"Software\Microsoft\Windows\CurrentVersion\Run");
        assert_eq!(
            value.command,
            r#""C:\Program Files\Codevisor Rust Alpha\codevisor-desktop.exe""#
        );
    }

    #[test]
    fn invalid_commands_never_reach_the_registry() {
        for path in [
            r"codevisor-desktop.exe",
            r"C:\Program Files\Codevisor\Codevisor.exe",
            r"C:\Users\dev\Downloads\codevisor-desktop.exe",
            r"C:\checkout\packages\automation\dist\codevisor-desktop.exe",
            r#"C:\prefix" --arg "\Codevisor Rust Alpha\codevisor-desktop.exe"#,
            "C:\\bad\npath\\Codevisor Rust Alpha\\codevisor-desktop.exe",
        ] {
            assert!(RunValue::for_executable(path).is_none(), "{path}");
        }
        let long = format!(
            r"C:\{}\Codevisor Rust Alpha\codevisor-desktop.exe",
            "🦀".repeat(120)
        );
        assert!(RunValue::for_executable(&long).is_none());
    }
}
