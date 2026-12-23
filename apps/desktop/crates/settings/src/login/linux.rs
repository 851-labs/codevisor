use super::{CONFLICT, IDENTIFIER, NAME, Status};
use std::path::{Path, PathBuf};

struct Autostart {
    file: PathBuf,
    entry: String,
}

impl Autostart {
    fn new(config: &Path, executable: &str, user_bin: Option<&Path>) -> Option<Self> {
        let directory = executable.strip_suffix("/codevisor-desktop")?;
        let installed = matches!(directory, "/usr/bin" | "/usr/local/bin" | "/opt")
            || directory.starts_with("/opt/")
            || user_bin.is_some_and(|bin| bin == Path::new(directory));
        if !installed
            || executable.contains('=')
            || executable.split('/').any(|s| s == "..")
            || executable.chars().any(char::is_control)
        {
            return None;
        }

        let file = config
            .join("autostart")
            .join(format!("{IDENTIFIER}.desktop"));
        let command = quoted_exec(executable);
        let entry = format!(
            "[Desktop Entry]\nType=Application\nName={NAME}\nExec={command}\nTerminal=false\n"
        );
        Some(Self { file, entry })
    }

    fn status_for(&self, content: &str) -> Status {
        let mut disabled = false;
        let lines = content.lines().filter(|line| match *line {
            "Hidden=true" | "X-GNOME-Autostart-enabled=false" => {
                disabled = true;
                false
            }
            "" | "Hidden=false" | "X-GNOME-Autostart-enabled=true" => false,
            _ => true,
        });
        if !lines.eq(self.entry.lines()) {
            return Status::Unavailable(CONFLICT);
        }
        Status::Registered(!disabled)
    }
}

// Desktop entries decode string escapes before tokenizing the quoted Exec field.
fn quoted_exec(path: &str) -> String {
    let mut command = String::from("\"");
    for ch in path.chars() {
        match ch {
            '\\' => command.push_str(r"\\\\"),
            '"' | '$' | '`' => {
                command.push_str(r"\\");
                command.push(ch);
            }
            '%' => command.push_str("%%"),
            _ => command.push(ch),
        }
    }
    command.push('"');
    command
}

#[cfg(target_os = "linux")]
mod files {
    use super::Autostart;
    use crate::login::{CONFLICT, READ_ERROR, Request, Service, State, Status};
    use std::{
        fs,
        io::{self, Write},
        path::Path,
    };

    pub(in crate::login) fn run(request: Request, executable: &Path) -> State {
        let Some(config) = dirs::config_dir().filter(|dir| dir.is_absolute()) else {
            return State::Current(Status::Unavailable(READ_ERROR));
        };
        let Some(mut entry) = executable
            .to_str()
            .and_then(|path| Autostart::new(&config, path, dirs::executable_dir().as_deref()))
        else {
            return State::Ineligible(
                "Install codevisor-desktop in your local bin directory, /usr/bin, /usr/local/bin or /opt to enable Open at login.",
            );
        };
        request.apply(&mut entry)
    }

    impl Autostart {
        fn existing(&self) -> io::Result<Option<Status>> {
            match fs::symlink_metadata(&self.file) {
                Ok(meta) if meta.is_file() && meta.len() <= 32 * 1024 => {
                    let content = fs::read_to_string(&self.file)?;
                    Ok(Some(self.status_for(&content)))
                }
                Ok(_) => Ok(Some(Status::Unavailable(CONFLICT))),
                Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
                Err(error) => Err(error),
            }
        }
    }

    impl Service for Autostart {
        fn status(&self) -> io::Result<Status> {
            Ok(self.existing()?.unwrap_or(Status::Registered(false)))
        }

        fn set(&mut self, enabled: bool) -> io::Result<()> {
            if !enabled {
                return fs::remove_file(&self.file);
            }
            let directory = self.file.parent().ok_or(io::ErrorKind::InvalidInput)?;
            fs::create_dir_all(directory)?;
            let mut stage = tempfile::NamedTempFile::new_in(directory)?;
            stage.write_all(self.entry.as_bytes())?;
            match self.existing()? {
                None => stage.persist_noclobber(&self.file)?,
                Some(Status::Registered(false)) => stage.persist(&self.file)?,
                _ => return Err(io::ErrorKind::AlreadyExists.into()),
            };
            Ok(())
        }
    }
}

#[cfg(target_os = "linux")]
pub(super) use files::run;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn xdg_entry_quotes_one_executable_and_escapes_strings_and_field_codes() {
        let dir = Path::new("/home/user/config override");
        let executable = "/opt/Codevisor \"%f\" $HOME `bin` \\/codevisor-desktop";
        let item = Autostart::new(dir, executable, None).unwrap();
        assert_eq!(
            item.file,
            dir.join("autostart/com.851labs.Codevisor.Rust.Alpha.desktop")
        );
        assert_eq!(
            item.entry,
            concat!(
                "[Desktop Entry]\nType=Application\nName=Codevisor Rust Alpha\n",
                "Exec=\"/opt/Codevisor \\\\\"%%f\\\\\" \\\\$HOME \\\\`bin\\\\` \\\\\\\\/codevisor-desktop\"\n",
                "Terminal=false\n"
            )
        );
    }

    #[test]
    fn custom_user_bin_only_matches_the_configured_install_location() {
        let dir = Path::new("/home/user/.config");
        let path = "/home/user/tools/codevisor-desktop";
        let bin = Path::new("/home/user/tools");
        assert!(Autostart::new(dir, path, Some(bin)).is_some());
        assert!(Autostart::new(dir, path, None).is_none());
    }

    #[test]
    fn only_own_entry_can_be_reenabled_or_removed() {
        let item =
            Autostart::new(Path::new("/config"), "/usr/bin/codevisor-desktop", None).unwrap();
        let entry = "[Desktop Entry]\nType=Application\nName=Codevisor Rust Alpha\nExec=\"/usr/bin/codevisor-desktop\"\nTerminal=false\n";
        assert_eq!(item.status_for(entry), Status::Registered(true));
        for setting in ["Hidden=true", "X-GNOME-Autostart-enabled=false"] {
            assert_eq!(
                item.status_for(&format!("{entry}{setting}\n")),
                Status::Registered(false)
            );
        }
        for other in [
            entry.replace("/usr/bin", "/other"),
            format!("{entry}Exec=other\n"),
        ] {
            assert_eq!(item.status_for(&other), Status::Unavailable(CONFLICT));
        }
    }

    #[test]
    fn invalid_xdg_exec_or_extra_lines_are_rejected() {
        for path in [
            "codevisor-desktop",
            "/bin/codevisor",
            "/tmp/codevisor-desktop",
            "/home/user/Downloads/codevisor-desktop",
            "/opt/a=b/codevisor-desktop",
            "/opt/../tmp/codevisor-desktop",
            "/opt/a\nExec=other/codevisor-desktop",
            "/opt/a\r/codevisor-desktop",
        ] {
            assert!(Autostart::new(Path::new("/config"), path, None).is_none());
        }
    }
}
