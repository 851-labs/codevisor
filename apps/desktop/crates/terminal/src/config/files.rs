mod theme;

use std::{
    env,
    ffi::{OsStr, OsString},
    fs::{File, Metadata},
    io::Read,
    path::{Component, Path, PathBuf},
};

use crate::settings::Settings;

const MAX_FILE_BYTES: u64 = 1024 * 1024;

pub(super) fn directories(test_app: bool) -> Vec<PathBuf> {
    if cfg!(test) || test_app {
        return Vec::new();
    }
    config_directories(env::consts::OS, cfg!(debug_assertions), env::var_os)
}

pub(super) fn load(directories: &[PathBuf], dark: bool) -> Settings {
    let files = directories.iter().flat_map(|dir| {
        ["config", "config.ghostty"]
            .into_iter()
            .filter_map(move |name| open_file(dir, Path::new(name)))
    });
    parse_files(files, dark, |name| {
        let path = Path::new("themes").join(name);
        directories
            .iter()
            .rev()
            .find_map(|dir| read_contents(open_file(dir, &path)?))
    })
}

fn parse_files(
    files: impl IntoIterator<Item = impl Read>,
    dark: bool,
    read_theme: impl FnOnce(&str) -> Option<String>,
) -> Settings {
    let sources: Vec<_> = files.into_iter().filter_map(read_contents).collect();
    let mut settings = Settings::default();
    if let Some(contents) = theme::selected(&sources, dark).and_then(read_theme) {
        settings.overlay_theme(&contents);
    }
    for source in sources {
        settings.overlay(&source);
    }
    settings
}

fn config_directories(
    os: &str,
    debug: bool,
    var: impl Fn(&'static str) -> Option<OsString>,
) -> Vec<PathBuf> {
    if var("CODEVISOR_APP_STORE_SCREENSHOTS").as_deref() == Some(OsStr::new("1"))
        || var("CODEVISOR_BENTO_RENDER").is_some()
        || var("CODEVISOR_BENTO_NOTIFICATIONS").is_some()
    {
        return Vec::new();
    }

    if let Some(profile) = var("CODEVISOR_DESKTOP_DATA") {
        return local_root(profile)
            .into_iter()
            .map(|root| root.join("ghostty"))
            .collect();
    }
    if debug
        || var("CODEVISOR_DESKTOP_WORKTREE").is_some()
        || var("CODEVISOR_DESKTOP_REPO").is_some()
    {
        return Vec::new();
    }

    let home = var("HOME").and_then(local_root);
    let xdg = var("XDG_CONFIG_HOME").and_then(local_root).or_else(|| {
        if os == "windows" {
            var("LOCALAPPDATA").and_then(local_root)
        } else {
            home.as_ref().map(|root| root.join(".config"))
        }
    });
    let mut directories = Vec::new();
    if let Some(root) = xdg {
        directories.push(root.join("ghostty"));
    }
    if os == "macos"
        && let Some(root) = home
    {
        directories.push(root.join("Library/Application Support/com.mitchellh.ghostty"));
    }
    directories
}

fn local_root(value: OsString) -> Option<PathBuf> {
    let path = PathBuf::from(value);
    if !path.is_absolute() || path.components().any(|part| part == Component::ParentDir) {
        return None;
    }
    #[cfg(windows)]
    if !matches!(path.components().next(), Some(Component::Prefix(p)) if matches!(p.kind(), std::path::Prefix::Disk(_)))
    {
        return None;
    }
    Some(path)
}

fn open_file(root: &Path, relative: &Path) -> Option<File> {
    let path = checked_path(root, relative)?;
    let info = path.symlink_metadata().ok()?;
    if !regular_file(&info) {
        return None;
    }
    let file = open_read_only(&path)?;
    let opened = file.metadata().ok()?;
    if !regular_file(&opened) {
        return None;
    }
    checked_path(root, relative)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let current = path.symlink_metadata().ok()?;
        for candidate in [&info, &current] {
            if candidate.dev() != opened.dev() || candidate.ino() != opened.ino() {
                return None;
            }
        }
    }
    Some(file)
}

fn checked_path(root: &Path, relative: &Path) -> Option<PathBuf> {
    check_directory(root.parent()?)?;
    let mut path = root.to_owned();
    for component in relative.components() {
        let Component::Normal(name) = component else {
            return None;
        };
        check_directory(&path)?;
        path.push(name);
    }
    Some(path)
}

fn open_read_only(path: &Path) -> Option<File> {
    let mut options = File::options();
    options.read(true);
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::fs::OpenOptionsExt;
        const O_NOFOLLOW: i32 = 0x100;
        const O_NONBLOCK: i32 = 0x04;
        options.custom_flags(O_NOFOLLOW | O_NONBLOCK);
    }
    #[cfg(all(
        target_os = "linux",
        any(
            target_arch = "x86_64",
            target_arch = "x86",
            target_arch = "riscv64",
            target_arch = "aarch64",
            target_arch = "arm"
        )
    ))]
    {
        use std::os::unix::fs::OpenOptionsExt;
        const O_NOFOLLOW: i32 = if cfg!(any(target_arch = "arm", target_arch = "aarch64")) {
            0x8000
        } else {
            0x20000
        };
        const O_NONBLOCK: i32 = 0x800;
        options.custom_flags(O_NOFOLLOW | O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    options.open(path).ok()
}

fn check_directory(path: &Path) -> Option<()> {
    let info = path.symlink_metadata().ok()?;
    (info.is_dir() && !redirected(&info)).then_some(())
}

fn regular_file(info: &Metadata) -> bool {
    #[cfg(unix)]
    if std::os::unix::fs::MetadataExt::nlink(info) != 1 {
        return false;
    }
    info.is_file() && !redirected(info) && info.len() <= MAX_FILE_BYTES
}

fn redirected(info: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
        info.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
    }
    #[cfg(not(windows))]
    info.is_symlink()
}

fn read_contents(file: impl Read) -> Option<String> {
    let mut contents = String::new();
    file.take(MAX_FILE_BYTES + 1)
        .read_to_string(&mut contents)
        .ok()?;
    (contents.len() as u64 <= MAX_FILE_BYTES && !contents.contains('\0')).then_some(contents)
}

#[cfg(test)]
mod tests;
