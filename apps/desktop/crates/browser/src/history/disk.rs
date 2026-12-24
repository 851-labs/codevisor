mod icons;
pub(super) mod stores;

use super::{MAX_HISTORY, MAX_URL_BYTES, Recent, Visit};
use crate::location;
use async_channel::Receiver;
use futures::channel::oneshot;
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
};

const MAX_BYTES: u64 = (MAX_HISTORY * (MAX_URL_BYTES + 4096)) as u64;

pub(super) enum Command {
    Load(String, oneshot::Sender<Recent>),
    LoadIcons(String, oneshot::Sender<crate::favicon::Icons>),
    Icon(String, url::Origin, std::sync::Arc<gpui::Image>),
    Record(String, Visit),
    Clear(String, oneshot::Sender<io::Result<()>>),
    Stores(stores::Request),
    PreflightReset(oneshot::Sender<io::Result<()>>),
    Reset(oneshot::Sender<io::Result<()>>),
    Flush(oneshot::Sender<()>),
}

#[derive(Default)]
struct Cache {
    loaded: HashMap<String, Recent>,
    dirty: HashSet<String>,
}

pub(super) async fn run(directory: PathBuf, commands: Receiver<Command>) {
    let mut cache = Cache::default();
    while let Ok(first) = commands.recv().await {
        cache.apply(&directory, first).await;
        for _ in 0..commands.len() {
            let Ok(command) = commands.try_recv() else {
                break;
            };
            cache.apply(&directory, command).await;
        }
        cache.flush(&directory);
    }
}

impl Cache {
    async fn apply(&mut self, directory: &Path, command: Command) {
        match command {
            Command::Load(key, ready) => {
                let recent = self.loaded.entry(key.clone()).or_insert_with(|| {
                    load(&directory.join(format!("{key}.json"))).unwrap_or_default()
                });
                let _ = ready.send(recent.clone());
            }
            Command::LoadIcons(key, ready) => {
                if let Some(recent) = self.loaded.get(&key) {
                    let _ = ready.send(icons::load(directory, &key, recent));
                }
            }
            Command::Icon(key, origin, image) => {
                if let Some(recent) = self.loaded.get(&key) {
                    icons::save(directory, &key, recent, &origin, &image);
                }
            }
            Command::Record(key, visit) => {
                let recent = self.loaded.entry(key.clone()).or_default();
                let oldest = recent.0.get(MAX_HISTORY - 1).map(|visit| visit.url.clone());
                if recent.record(visit) {
                    if let Some(oldest) = oldest {
                        icons::prune(directory, &key, recent, &oldest);
                    }
                    self.dirty.insert(key);
                }
            }
            Command::Clear(key, reply) => {
                self.loaded.remove(&key);
                self.dirty.remove(&key);
                let _ = reply.send(purge(directory, Some(&key)));
            }
            Command::Stores(request) => request.run(directory).await,
            Command::PreflightReset(reply) => {
                let _ = reply.send(stores::preflight(directory));
            }
            Command::Reset(reply) => {
                self.loaded.clear();
                self.dirty.clear();
                let result = stores::prepare_reset(directory).and_then(|()| purge(directory, None));
                let _ = reply.send(result);
            }
            Command::Flush(reply) => {
                self.flush(directory);
                let _ = reply.send(());
            }
        }
    }

    fn flush(&mut self, directory: &Path) {
        for key in self.dirty.drain() {
            if write(&directory.join(format!("{key}.json")), &self.loaded[&key]).is_err() {
                eprintln!("Could not save browser history.");
            }
        }
    }
}

fn validate(directory: &Path) -> io::Result<()> {
    if let Some(root) = directory.parent() {
        validate_folder(root)?;
    }
    validate_folder(directory)
}

fn validate_folder(path: &Path) -> io::Result<()> {
    let info = path.symlink_metadata()?;
    if !info.is_dir() || super::redirected(&info) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Invalid history folder",
        ));
    }
    Ok(())
}

fn purge(directory: &Path, machine: Option<&str>) -> io::Result<()> {
    if !directory.try_exists()? {
        return Ok(());
    }
    validate(directory)?;
    let mut result = Ok(());
    for entry in fs::read_dir(directory)? {
        let entry = entry?;
        let name = entry.file_name();
        let Some((key, suffix)) = name.to_str().and_then(|name| name.split_once('.')) else {
            continue;
        };
        if key.len() != 64
            || !key.bytes().all(|c| c.is_ascii_hexdigit())
            || machine.is_some_and(|m| m != key)
        {
            continue;
        }
        if suffix == "json" || suffix.ends_with(".pending") || icons::matches(suffix) {
            result = result.and(fs::remove_file(entry.path()));
        }
    }
    result
}

fn read_bounded(path: &Path, limit: u64) -> io::Result<Vec<u8>> {
    validate(
        path.parent()
            .ok_or_else(|| io::Error::other("Missing history folder"))?,
    )?;
    let info = path.symlink_metadata()?;
    if !info.is_file() || super::redirected(&info) || info.len() > limit {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Invalid browser history file",
        ));
    }
    let mut bytes = Vec::new();
    fs::File::open(path)?
        .take(limit + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > limit {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Oversized browser history file",
        ));
    }
    Ok(bytes)
}

fn load(path: &Path) -> io::Result<Recent> {
    let bytes = read_bounded(path, MAX_BYTES)?;
    let saved: Vec<Visit> = serde_json::from_slice(&bytes)?;
    let mut recent = Recent::default();
    for visit in saved.into_iter().take(MAX_HISTORY).rev() {
        if visit.url.len() <= MAX_URL_BYTES
            && let Some(url) = location::document(&visit.url)
            && let Some(safe) = Visit::from_page(&url, &visit.title)
        {
            recent.record(safe);
        }
    }
    Ok(recent)
}

fn write(path: &Path, recent: &Recent) -> io::Result<()> {
    write_bytes(path, &serde_json::to_vec(&recent.0)?)
}

fn write_bytes(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let directory = path
        .parent()
        .ok_or_else(|| io::Error::other("Missing history folder"))?;
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    if let Some(root) = directory.parent() {
        builder.create(root)?;
        validate_folder(root)?;
    }
    builder.create(directory)?;
    validate(directory)?;
    let mut staged = tempfile::Builder::new()
        .prefix(&format!(
            "{}.",
            path.file_stem().unwrap_or_default().to_string_lossy()
        ))
        .suffix(".pending")
        .tempfile_in(directory)?;
    staged.write_all(bytes)?;
    staged.as_file().sync_all()?;
    staged.persist(path)?;
    Ok(())
}
