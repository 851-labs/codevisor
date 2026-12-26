use super::{
    Launch, Runtime,
    folders::{DATABASE, LOCATIONS},
};
use anyhow::{Result, ensure};
use std::{
    env,
    ffi::OsString,
    path::{Path, PathBuf},
    process::{self, Stdio},
};
use tokio::process::Command;

impl Launch {
    pub(super) fn entry(&self) -> PathBuf {
        match &self.runtime {
            Runtime::Development(repo) => repo.join("apps/server/dist/main.js"),
            Runtime::Packaged(package) => package.entry(),
        }
    }

    pub(super) fn command(&self, root: &Path, boot: &str) -> Result<Command> {
        let suffix = self
            .callback
            .strip_prefix("codevisor-dev-")
            .unwrap_or_default();
        ensure!(
            suffix.len() == 10
                && suffix
                    .bytes()
                    .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        );
        let instance = format!("rust-{suffix}");
        let mut command = Command::new(&self.node);
        command
            .current_dir(root)
            .stdin(Stdio::null())
            .env_clear()
            .env("CODEVISOR_DEV_INSTANCE_ID", &instance)
            .env("CODEVISOR_DEV_WORKTREE", &instance)
            .env("CODEVISOR_DEV_URL_SCHEME", &self.callback)
            .env("GIT_CEILING_DIRECTORIES", env::join_paths([root])?)
            .env("PATH", self.path()?)
            .arg(self.entry())
            .args([
                "serve",
                "--host",
                "127.0.0.1",
                "--port",
                "0",
                "--auth",
                "token",
                "--kind",
                "local",
                "--direct-path",
                "disabled",
                "--app-owned",
                "1",
                "--owner-pid",
                &process::id().to_string(),
                "--boot-id",
                boot,
                "--db",
            ])
            .arg(root.join("data").join(DATABASE));
        for (key, folder) in LOCATIONS {
            command.env(key, root.join(folder));
        }
        if matches!(self.runtime, Runtime::Packaged(_)) {
            command
                .env("CODEVISOR_APP_HOSTED", "1")
                .stdout(Stdio::null())
                .stderr(Stdio::null());
            #[cfg(unix)]
            command.process_group(0);
        }
        #[cfg(unix)]
        command.env("SHELL", "/bin/sh").env("LANG", "en_US.UTF-8");
        #[cfg(windows)]
        {
            let system = system_root()?;
            command
                .creation_flags(0x08000000)
                .env("SystemRoot", &system)
                .env("WINDIR", &system)
                .env("COMSPEC", system.join("System32/cmd.exe"))
                .env("PATHEXT", ".COM;.EXE;.BAT;.CMD");
        }
        Ok(command)
    }

    fn path(&self) -> Result<OsString> {
        let parent = self
            .node
            .parent()
            .ok_or_else(|| anyhow::anyhow!("Missing Node directory."))?;
        let mut paths = vec![parent.to_owned()];
        #[cfg(unix)]
        paths.extend(
            [
                "/usr/bin",
                "/bin",
                "/usr/sbin",
                "/sbin",
                "/opt/homebrew/bin",
                "/usr/local/bin",
            ]
            .map(PathBuf::from),
        );
        #[cfg(windows)]
        {
            let system = system_root()?;
            if let Runtime::Packaged(package) = &self.runtime {
                paths.extend(package.tools());
            }
            paths.extend([system.join("System32"), system]);
            if let Some(base) = env::var_os("ProgramFiles")
                .map(PathBuf::from)
                .filter(|p| p.is_absolute())
            {
                paths.push(base.join("Git/cmd"));
            }
        }
        let git = if cfg!(windows) { "git.exe" } else { "git" };
        if matches!(self.runtime, Runtime::Development(_))
            && !paths.iter().any(|dir| dir.join(git).is_file())
            && let Some(path) = env::var_os("PATH")
            && let Some(dir) =
                env::split_paths(&path).find(|dir| dir.is_absolute() && dir.join(git).is_file())
        {
            paths.push(dir);
        }
        Ok(env::join_paths(paths)?)
    }
}

#[cfg(windows)]
fn system_root() -> Result<PathBuf> {
    env::var_os("SystemRoot")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .ok_or_else(|| anyhow::anyhow!("Missing Windows directory."))
}
