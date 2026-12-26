use std::{
    env,
    path::{Path, PathBuf},
};

pub(crate) const NODE: &str = "CODEVISOR_DESKTOP_LOCAL_NODE";
pub(crate) const FLAG: &str = "--codevisor-desktop-local-server";

pub(crate) fn root(repo: &Path) -> PathBuf {
    repo.join("tmp/desktop/local-server")
}

pub(crate) fn requested() -> bool {
    env::args_os()
        .nth(if cfg!(target_os = "macos") { 2 } else { 1 })
        .is_some_and(|arg| arg == FLAG)
}
