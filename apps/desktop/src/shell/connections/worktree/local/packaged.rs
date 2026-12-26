use super::{Directory, folders};
use anyhow::{Context, Result, ensure};
use desktop_core::{
    ServerBuild,
    profile_path::{Kind, profile_directory},
};
use same_file::Handle;
use serde::Deserialize;
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::OnceLock,
};

const STORAGE_MARKER: &str = ".codevisor-rust-server";
const SIGNATURE: &[u8] = b"Codevisor Rust Alpha local server v1\n";

pub(super) struct Package {
    resources: PathBuf,
    build: OnceLock<ServerBuild>,
    folder: OnceLock<Handle>,
}

#[derive(Deserialize)]
struct Manifest {
    schema: u32,
    #[serde(flatten)]
    runtime: Identity,
}

#[derive(Deserialize, PartialEq, Eq)]
struct Identity {
    target: String,
    #[serde(flatten)]
    build: ServerBuild,
}

pub(super) fn callback(profile: &Directory) -> Result<String> {
    let root = profile.checked()?;
    #[cfg(target_os = "macos")]
    return crate::profile::launch::packaged_callback(root);
    #[cfg(not(target_os = "macos"))]
    Ok(desktop_callbacks::Callbacks::bundled(root)?
        .scheme()
        .to_owned())
}

fn target() -> Option<&'static str> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") => Some("darwin-arm64"),
        ("macos", "x86_64") => Some("darwin-x64"),
        ("linux", "aarch64") => Some("linux-arm64"),
        ("linux", "x86_64") => Some("linux-x64"),
        ("windows", "x86_64") => Some("windows-x64"),
        _ => None,
    }
}

fn resources(executable: &Path) -> Option<PathBuf> {
    if !executable.is_absolute() {
        return None;
    }
    #[cfg(target_os = "macos")]
    {
        if !executable.ends_with("Contents/MacOS/Codevisor Rust Alpha") {
            return None;
        }
        Some(
            executable
                .parent()?
                .parent()?
                .join("Resources/CodevisorServer"),
        )
    }
    #[cfg(not(target_os = "macos"))]
    {
        let name = if cfg!(windows) {
            "codevisor-desktop.exe"
        } else {
            "codevisor-desktop"
        };
        if !executable.ends_with(name) {
            return None;
        }
        Some(executable.parent()?.join("CodevisorServer"))
    }
}

fn regular(path: &Path) -> Result<()> {
    ensure!(Kind::at(path)? == Kind::File && path.metadata()?.len() > 0);
    Ok(())
}

fn read(path: &Path) -> Result<String> {
    regular(path)?;
    ensure!(path.metadata()?.len() <= 64 * 1024);
    Ok(fs::read_to_string(path)?)
}

impl Package {
    pub(super) fn detect(executable: &Path) -> Option<Self> {
        let resources = resources(executable)?;
        if Kind::at(&resources).ok()? != Kind::Directory
            || Kind::at(&resources.join("runtime.json")).ok()? != Kind::File
        {
            return None;
        }
        target()?;
        Some(Self {
            resources,
            build: OnceLock::new(),
            folder: OnceLock::new(),
        })
    }

    fn root(&self) -> PathBuf {
        self.resources
            .join(target().expect("validated server target"))
    }

    fn dist(&self) -> PathBuf {
        if cfg!(windows) {
            self.root().join("apps/server/dist")
        } else {
            self.root()
        }
    }

    pub(super) fn node(&self) -> PathBuf {
        self.root().join(if cfg!(windows) {
            "runtime/node/node.exe"
        } else {
            "bin/node"
        })
    }

    #[cfg(windows)]
    pub(super) fn tools(&self) -> [PathBuf; 2] {
        [
            self.root().join("runtime/bun"),
            self.root().join("runtime/git/cmd"),
        ]
    }

    pub(super) fn entry(&self) -> PathBuf {
        self.dist().join("main.js")
    }

    pub(super) fn build(&self) -> Result<&ServerBuild> {
        self.build.get().context("Missing server build identity.")
    }

    pub(super) fn verify(&self) -> Result<()> {
        let dist = self.dist();
        let node = self.node();
        for directory in [
            dist.as_path(),
            node.parent().context("Missing Node directory.")?,
        ] {
            ensure!(profile_directory(directory)? == directory);
        }
        let marker: Manifest = serde_json::from_str(&read(&self.resources.join("runtime.json"))?)?;
        let identity: Identity = serde_json::from_str(&read(&dist.join("BUILD.json"))?)?;
        ensure!(
            marker.schema == 1
                && marker.runtime == identity
                && Some(identity.target.as_str()) == target()
        );
        if !cfg!(windows) {
            ensure!(read(&dist.join("TARGET"))?.trim() == identity.target);
        }
        let build = identity.build;
        ensure!(
            build.build_number > 0
                && build.version == read(&dist.join("VERSION"))?.trim()
                && [&build.version, &build.source_revision]
                    .into_iter()
                    .all(|value| !value.is_empty()
                        && value.len() <= 128
                        && value
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b".+_-".contains(&b)))
        );
        regular(&self.entry())?;
        regular(&node)?;
        #[cfg(windows)]
        for (folder, exe) in self.tools().into_iter().zip(["bun.exe", "git.exe"]) {
            ensure!(profile_directory(&folder)? == folder);
            regular(&folder.join(exe))?;
        }
        ensure!(*self.build.get_or_init(|| build.clone()) == build);
        Ok(())
    }

    pub(super) fn storage(&self, profile: &Path, create: bool) -> Result<PathBuf> {
        let mut name = profile
            .file_name()
            .context("Missing desktop profile name.")?
            .to_owned();
        name.push(" Server");
        let root = profile.with_file_name(name);
        let marker = root.join(STORAGE_MARKER);
        if create && self.folder.get().is_none() && Kind::at(&root)? == Kind::Missing {
            folders::create(&root)?;
            let mut file = fs::File::create_new(&marker)?;
            file.write_all(SIGNATURE)?;
            file.sync_all()?;
        }
        ensure!(profile_directory(&root)? == root);
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            let permissions = root.metadata()?;
            ensure!(
                permissions.mode() & 0o077 == 0 && permissions.uid() == profile.metadata()?.uid()
            );
        }
        folders::private_file(&marker)?;
        ensure!(
            marker.metadata()?.len() == SIGNATURE.len() as u64 && fs::read(marker)? == SIGNATURE
        );
        let folder = Handle::from_path(&root)?;
        if self.folder.get().is_none() {
            self.folder
                .set(folder)
                .map_err(|_| anyhow::anyhow!("Local server folder changed."))?;
        } else {
            ensure!(self.folder.get() == Some(&folder));
        }
        Ok(root)
    }
}

#[cfg(all(test, any(target_arch = "x86_64", all(unix, target_arch = "aarch64"))))]
mod tests;
