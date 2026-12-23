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

use url::Url;

const MAX_BYTES: u64 = (MAX_HISTORY * (MAX_URL_BYTES + 4096)) as u64;

pub(super) enum Command {
    Load(String, oneshot::Sender<Recent>),
    Record(String, Visit),
    Clear(String, oneshot::Sender<io::Result<()>>),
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
        cache.apply(&directory, first);
        for _ in 0..commands.len() {
            let Ok(command) = commands.try_recv() else {
                break;
            };
            cache.apply(&directory, command);
        }
        cache.flush(&directory);
    }
}

impl Cache {
    fn apply(&mut self, directory: &Path, command: Command) {
        match command {
            Command::Load(key, ready) => {
                let recent = self.loaded.entry(key.clone()).or_insert_with(|| {
                    load(&directory.join(format!("{key}.json"))).unwrap_or_default()
                });
                let _ = ready.send(recent.clone());
            }
            Command::Record(key, visit) => {
                if self.loaded.entry(key.clone()).or_default().record(visit) {
                    self.dirty.insert(key);
                }
            }
            Command::Clear(key, reply) => {
                self.loaded.remove(&key);
                self.dirty.remove(&key);
                let _ = reply.send(purge(directory, Some(&key)));
            }
            Command::Reset(reply) => {
                self.loaded.clear();
                self.dirty.clear();
                let _ = reply.send(purge(directory, None));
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
    if !directory.symlink_metadata()?.is_dir() {
        return Err(io::Error::other("Invalid history folder"));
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
        if suffix == "json" || suffix.ends_with(".pending") {
            result = result.and(fs::remove_file(entry.path()));
        }
    }
    result
}

fn load(path: &Path) -> io::Result<Recent> {
    validate(
        path.parent()
            .ok_or_else(|| io::Error::other("Missing history folder"))?,
    )?;
    let info = path.symlink_metadata()?;
    if !info.is_file() || info.len() > MAX_BYTES {
        return Ok(Recent::default());
    }
    let mut bytes = Vec::new();
    fs::File::open(path)?
        .take(MAX_BYTES + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_BYTES {
        return Ok(Recent::default());
    }
    let saved: Vec<Visit> = serde_json::from_slice(&bytes)?;
    let mut recent = Recent::default();
    for visit in saved.into_iter().take(MAX_HISTORY).rev() {
        if visit.url.len() <= MAX_URL_BYTES
            && Url::parse(&visit.url).is_ok_and(|url| location::is_web(&url))
            && let Some(url) = location::navigation(&visit.url)
            && let Some(safe) = Visit::from_page(&url, &visit.title)
        {
            recent.record(safe);
        }
    }
    Ok(recent)
}

fn write(path: &Path, recent: &Recent) -> io::Result<()> {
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
    builder.create(directory)?;
    validate(directory)?;
    let mut staged = tempfile::Builder::new()
        .prefix(&format!(
            "{}.",
            path.file_stem().unwrap_or_default().to_string_lossy()
        ))
        .suffix(".pending")
        .tempfile_in(directory)?;
    let bytes = serde_json::to_vec(&recent.0)?;
    staged.write_all(&bytes)?;
    staged.as_file().sync_all()?;
    staged.persist(path)?;
    Ok(())
}
