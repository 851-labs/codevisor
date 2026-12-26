use super::{Launch, Runtime};
use anyhow::{Result, ensure};
use desktop_core::profile_path::{Kind, profile_directory};
use std::{
    fs,
    path::{Path, PathBuf},
};

pub(super) const DATABASE: &str = "rust-local.sqlite";
pub(super) const LOCATIONS: &[(&str, &str)] = &[
    ("CODEVISOR_DATA_DIR", "data"),
    ("CODEVISOR_DEV_DATA_DIR", "data"),
    ("CODEVISOR_DEV_LOGS_DIR", "logs"),
    ("CODEVISOR_LOGS_DIR", "logs"),
    ("CODEVISOR_DEV_CACHE_DIR", "cache"),
    ("CODEVISOR_WORKTREES_ROOT", "worktrees"),
    ("CODEVISOR_REPOS_ROOT", "repos"),
    ("CODEVISOR_PLUGINS_ROOT", "plugins"),
    ("HOME", "home"),
    ("USERPROFILE", "home"),
    ("XDG_CONFIG_HOME", "config"),
    ("XDG_CACHE_HOME", "cache"),
    ("XDG_DATA_HOME", "user-data"),
    ("XDG_STATE_HOME", "state"),
    ("TMP", "temp"),
    ("TEMP", "temp"),
    ("TMPDIR", "temp"),
    ("APPDATA", "roaming"),
    ("LOCALAPPDATA", "local"),
];

impl Launch {
    pub(super) fn root(&self) -> Result<PathBuf> {
        let repo = match &self.runtime {
            Runtime::Development(repo) => repo,
            Runtime::Packaged(package) => return package.storage(self.profile.checked()?, false),
        };
        let root = crate::profile::local::root(repo);
        ensure!(self.profile.checked()? == root.join("client"));
        let marker = root.join(".codevisor-rust-local");
        let signature = b"codevisor-rust-local-v1\n";
        ensure!(
            Kind::at(&marker)? == Kind::File
                && marker.metadata()?.len() == signature.len() as u64
                && fs::read(&marker)? == signature
        );
        Ok(root)
    }

    pub(super) fn prepare(&self, resume: bool) -> Result<PathBuf> {
        if let Runtime::Packaged(package) = &self.runtime {
            package.verify()?;
            let storage = package.storage(self.profile.checked()?, !resume)?;
            if resume {
                let data = storage.join("data");
                ensure!(Kind::at(&data)? == Kind::Directory);
                let database = data.join(DATABASE);
                ensure!(Kind::at(&database)? == Kind::File && database.metadata()?.len() > 0);
            }
        }
        let root = self.root()?;
        for (_, name) in LOCATIONS {
            directory(&root.join(name))?;
        }
        check_data(&root.join("data"))?;
        for folder in [
            ".trash",
            ".trash.noindex",
            "workspaces",
            "workspaces.noindex",
            "worktrees.noindex",
            "bots",
            "bots.noindex",
        ] {
            existing_directory(&root.join("worktrees").join(folder))?;
        }
        if let Runtime::Development(repo) = &self.runtime {
            ensure!(
                profile_directory(&repo.join("apps/server/dist"))? == repo.join("apps/server/dist")
            );
        }
        ensure!(Kind::at(&self.entry())? == Kind::File);
        ensure!(self.node.is_absolute() && Kind::at(&self.node)? == Kind::File);
        Ok(root)
    }
}

pub(super) fn create(path: &Path) -> Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        fs::DirBuilder::new().mode(0o700).create(path)?;
    }
    #[cfg(not(unix))]
    fs::create_dir(path)?;
    Ok(())
}

fn directory(path: &Path) -> Result<()> {
    if Kind::at(path)? == Kind::Missing {
        create(path)?;
    }
    ensure!(Kind::at(path)? == Kind::Directory);
    Ok(())
}

fn check_data(data: &Path) -> Result<()> {
    for suffix in [
        "",
        "-wal",
        "-shm",
        "-journal",
        ".server-owner.json",
        ".server-lock",
        ".server-lock-journal",
        ".server-lock-wal",
        ".server-lock-shm",
    ] {
        private_file(&data.join(format!("{DATABASE}{suffix}")))?;
    }
    for file in [
        "server-port.json",
        "server-startup.json",
        "data-upgrade.json",
    ] {
        private_file(&data.join(file))?;
    }
    existing_directory(&data.join(format!("{DATABASE}.lock")))?;
    let attachments = data.join("attachments");
    if existing_directory(&attachments)? {
        existing_directory(&attachments.join("files"))?;
        let objects = attachments.join("objects");
        let hashes = objects.join("sha256");
        if existing_directory(&objects)? && existing_directory(&hashes)? {
            for entry in fs::read_dir(hashes)? {
                ensure!(existing_directory(&entry?.path())?);
            }
        }
    }
    Ok(())
}

fn existing_directory(path: &Path) -> Result<bool> {
    match Kind::at(path)? {
        Kind::Missing => Ok(false),
        Kind::Directory => Ok(true),
        _ => anyhow::bail!("Invalid local server directory."),
    }
}

pub(super) fn private_file(path: &Path) -> Result<()> {
    match Kind::at(path)? {
        Kind::Missing => return Ok(()),
        Kind::File => (),
        _ => anyhow::bail!("Invalid local server file."),
    }
    #[cfg(unix)]
    ensure!(std::os::unix::fs::MetadataExt::nlink(&path.symlink_metadata()?) == 1);
    #[cfg(windows)]
    ensure!(winapi_util::file::information(fs::File::open(path)?)?.number_of_links() == 1);
    Ok(())
}
