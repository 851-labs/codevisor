use std::{
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
};

use tokio::sync::{mpsc, oneshot};

use super::{Edit, Saved};

const FILE: &str = "model-picker.json";

pub(super) enum Command {
    Edit(Edit),
    Flush(oneshot::Sender<bool>),
}

pub(super) async fn run(
    directory: PathBuf,
    mut commands: mpsc::UnboundedReceiver<Command>,
    ready: oneshot::Sender<Saved>,
) {
    let path = directory.join(FILE);
    let initial = load(&path).inspect_err(|_| {
        eprintln!("Could not read model preferences. Changes will stay in memory.");
    });
    let mut writable = initial.is_ok();
    let mut saved = initial.unwrap_or_default();
    let _ = ready.send(saved.clone());
    let mut batch = Vec::new();
    let mut dirty = false;
    while commands.recv_many(&mut batch, 64).await > 0 {
        let mut flush = Vec::new();
        for command in batch.drain(..) {
            match command {
                Command::Edit(edit) => {
                    writable |= matches!(edit, Edit::Reset);
                    saved.apply(&edit);
                    dirty = true;
                }
                Command::Flush(reply) => flush.push(reply),
            }
        }
        if dirty && writable {
            dirty = persist(&path, &saved).is_err();
            if dirty {
                eprintln!("Could not save model preferences.");
            }
        }
        for reply in flush {
            let _ = reply.send(!dirty);
        }
    }
}

fn load(path: &Path) -> io::Result<Saved> {
    match path.symlink_metadata() {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Saved::default()),
        Err(e) => return Err(e),
        Ok(meta) if !meta.is_file() => return Err(io::Error::other("Expected a file")),
        Ok(_) => {}
    }
    Ok(serde_json::from_slice(&fs::read(path)?)?)
}

fn persist(path: &Path, saved: &Saved) -> io::Result<()> {
    if saved.favorites.is_empty() && saved.recent.is_empty() && saved.settings.is_empty() {
        return match fs::remove_file(path) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
            other => other,
        };
    }
    let dir = path
        .parent()
        .ok_or_else(|| io::Error::other("Invalid profile directory"))?;
    let mut file = tempfile::NamedTempFile::new_in(dir)?;
    serde_json::to_writer(&mut file, saved)?;
    file.flush()?;
    file.persist(path)?;
    Ok(())
}
