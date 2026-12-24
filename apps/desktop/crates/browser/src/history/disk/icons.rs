use super::{Recent, read_bounded, validate, write_bytes};
use crate::{favicon::Icons, location};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
};
use url::Origin;

const MAX_BYTES: u64 = 24 * 1024;

fn path(directory: &Path, key: &str, origin: &Origin) -> PathBuf {
    let hash = Sha256::digest(origin.ascii_serialization().as_bytes());
    let name: String = hash.iter().map(|b| format!("{b:02x}")).collect();
    directory.join(format!("{key}.{name}.png"))
}

pub(super) fn matches(suffix: &str) -> bool {
    suffix
        .strip_suffix(".png")
        .is_some_and(|name| name.len() == 64 && name.bytes().all(|byte| byte.is_ascii_hexdigit()))
}

fn visited(recent: &Recent, origin: &Origin) -> bool {
    let prefix = format!("{}/", origin.ascii_serialization());
    recent.visits().any(|visit| visit.url.starts_with(&prefix))
}

pub(super) fn load(directory: &Path, key: &str, recent: &Recent) -> Icons {
    let mut icons = Icons::default();
    let mut seen = HashSet::new();
    for visit in recent.visits() {
        let Some(page) = location::document(&visit.url) else {
            continue;
        };
        let origin = page.origin();
        if seen.insert(origin.clone())
            && let Ok(bytes) = read_bounded(&path(directory, key, &origin), MAX_BYTES)
        {
            icons.restore(&page, &bytes);
        }
    }
    icons
}

pub(super) fn save(
    directory: &Path,
    key: &str,
    recent: &Recent,
    origin: &Origin,
    image: &gpui::Image,
) {
    if image.bytes().len() as u64 <= MAX_BYTES && visited(recent, origin) {
        let _ = write_bytes(&path(directory, key, origin), image.bytes());
    }
}

pub(super) fn prune(directory: &Path, key: &str, recent: &Recent, evicted: &str) {
    if let Some(page) = location::document(evicted)
        && !visited(recent, &page.origin())
        && validate(directory).is_ok()
    {
        let _ = fs::remove_file(path(directory, key, &page.origin()));
    }
}
