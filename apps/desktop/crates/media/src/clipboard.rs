#[cfg(any(target_os = "linux", all(test, unix)))]
pub mod files;
use crate::{paths, preview::DeviceFile, transfer};
use anyhow::{Context as _, Result, ensure};
use desktop_core::{Client, download_name};
use gpui::{App, Context, Global};
use std::{
    fs, io,
    path::{Component, Path, PathBuf},
};
use tempfile::TempDir;
use tokio::sync::Semaphore;

pub struct Item {
    source: Source,
    name: String,
}

enum Source {
    File(String),
    Folder(String),
    Device(DeviceFile),
}

impl Item {
    pub fn file(url: String, name: &str) -> Self {
        Self {
            source: Source::File(url),
            name: transfer::suggested_name(name),
        }
    }

    pub fn device(file: DeviceFile, name: &str) -> Self {
        Self {
            source: Source::Device(file),
            name: transfer::suggested_name(name),
        }
    }

    pub fn entry(path: &str, name: &str, folder: bool) -> Self {
        let source = if folder {
            Source::Folder(paths::fs("archive", path))
        } else {
            Source::File(paths::fs("file", path))
        };
        Self {
            source,
            name: name.to_owned(),
        }
    }
}

#[derive(Default)]
struct Clipboard {
    generation: u64,
    handle: Option<arboard::Clipboard>,
    directory: Option<TempDir>,
}

impl Global for Clipboard {}

pub fn invalidate(cx: &mut App) {
    let state = cx.default_global::<Clipboard>();
    state.generation = state.generation.wrapping_add(1);
}

pub fn generation(cx: &App) -> u64 {
    cx.try_global::<Clipboard>()
        .map_or(0, |state| state.generation)
}

pub fn handle(cx: &mut App) -> Result<&mut arboard::Clipboard> {
    cx.default_global::<Clipboard>().handle()
}

pub fn copy<T: 'static>(
    client: Client,
    items: Vec<Item>,
    cx: &mut Context<T>,
    finish: impl FnOnce(&mut T, Option<String>) + 'static,
) {
    copy_queued(client, items, None, cx, finish);
}

pub fn copy_queued<T: 'static>(
    client: Client,
    items: Vec<Item>,
    permits: Option<std::sync::Arc<Semaphore>>,
    cx: &mut Context<T>,
    finish: impl FnOnce(&mut T, Option<String>) + 'static,
) {
    if items.is_empty() {
        return;
    }
    invalidate(cx);
    let generation = cx.global::<Clipboard>().generation;
    let work = async move {
        let _permit = if let Some(permits) = permits {
            let permit = permits.acquire_owned().await?;
            client.verify_connection().await?;
            Some(permit)
        } else {
            None
        };
        stage(client, items).await
    };
    desktop_ui::run(cx, work, move |view, result, cx| {
        let state = cx.global_mut::<Clipboard>();
        let result = if state.generation == generation {
            result.and_then(|files| state.publish(files))
        } else {
            Ok(())
        };
        finish(
            view,
            result.err().map(|err| format!("Unable to copy. {err}")),
        );
    })
    .detach();
}

struct Staged {
    directory: TempDir,
    paths: Vec<PathBuf>,
}

impl Clipboard {
    fn handle(&mut self) -> Result<&mut arboard::Clipboard> {
        if self.handle.is_none() {
            self.handle = Some(arboard::Clipboard::new()?);
        }
        self.handle.as_mut().context("Clipboard unavailable")
    }

    fn publish(&mut self, files: Staged) -> Result<()> {
        self.handle()?.set().file_list(&files.paths)?;
        if let Some(old) = self.directory.replace(files.directory) {
            tokio::task::spawn_blocking(move || drop(old));
        }
        Ok(())
    }
}

fn private_directory() -> Result<TempDir> {
    let mut builder = tempfile::Builder::new();
    builder.prefix("codevisor-file-copies-");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(fs::Permissions::from_mode(0o700));
    }
    Ok(builder.tempdir()?)
}

async fn stage(client: Client, items: Vec<Item>) -> Result<Staged> {
    let directory = tokio::task::spawn_blocking(private_directory).await??;
    let mut paths = Vec::with_capacity(items.len());
    for (index, item) in items.into_iter().enumerate() {
        ensure!(safe_name(&item.name), "Unsupported file name.");
        let parent = directory.path().join(index.to_string());
        tokio::fs::create_dir(&parent).await?;
        let target = parent.join(&item.name);
        match item.source {
            Source::Device(file) => {
                let staged = file.stage(parent).await?;
                let destination = target.clone();
                tokio::task::spawn_blocking(move || staged.persist_noclobber(destination))
                    .await??;
            }
            Source::File(url) => {
                transfer::save(client.clone(), url, target.clone()).await?;
            }
            Source::Folder(url) => {
                let path = directory.path().join(format!("{index}.tar"));
                let archive = transfer::save(client.clone(), url, path).await?;
                tokio::task::spawn_blocking(move || {
                    let file = fs::File::open(&archive)?;
                    extract(file, &parent, &item.name)?;
                    fs::remove_file(archive)?;
                    Ok::<_, anyhow::Error>(())
                })
                .await??;
            }
        }
        paths.push(target);
    }
    Ok(Staged { directory, paths })
}

fn safe_name(name: &str) -> bool {
    paths::valid_leaf(name) && download_name::is_portable_component(name)
}

fn destination(root: &Path, name: &str, path: &Path) -> Result<PathBuf> {
    let mut output = root.to_path_buf();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::Normal(part) if part.to_str().is_some_and(safe_name) => output.push(part),
            _ => anyhow::bail!("Unsupported path in folder."),
        }
    }
    ensure!(
        output.starts_with(root.join(name)),
        "Unexpected folder in archive."
    );
    Ok(output)
}

fn extract(reader: impl io::Read, root: &Path, name: &str) -> Result<()> {
    extract_folder(reader, root, name, usize::MAX, u64::MAX)
}

pub(super) fn extract_folder(
    reader: impl io::Read,
    root: &Path,
    name: &str,
    max_entries: usize,
    mut remaining: u64,
) -> Result<()> {
    ensure!(safe_name(name), "Unsupported folder name.");
    let mut archive = tar::Archive::new(reader);
    for (index, entry) in archive.entries()?.enumerate() {
        ensure!(index < max_entries, "Too many files in the folder.");
        let mut entry = entry?;
        let target = destination(root, name, &entry.path()?)?;
        let kind = entry.header().entry_type();
        if kind.is_dir() {
            fs::create_dir_all(&target)?;
        } else {
            ensure!(
                kind.is_file(),
                "Folder contains a link or special file. Download the archive instead."
            );
            let size = entry.size();
            remaining = remaining
                .checked_sub(size)
                .context("Folder is too large.")?;
            fs::create_dir_all(target.parent().context("Missing folder")?)?;
            let mut file = fs::File::create_new(target)?;
            let written = io::copy(&mut entry, &mut file)?;
            ensure!(written == size, "The file transfer was incomplete.");
        }
    }
    ensure!(root.join(name).is_dir(), "Missing folder in archive.");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn archive(kind: tar::EntryType) -> Vec<u8> {
        let mut builder = tar::Builder::new(Vec::new());
        let mut header = tar::Header::new_gnu();
        header.set_size(4);
        header.set_mode(0o644);
        header.set_entry_type(kind);
        if kind.is_symlink() {
            header.set_link_name("../outside").unwrap();
        }
        header.set_cksum();
        builder
            .append_data(&mut header, "./src/sub/note.md", &b"text"[..])
            .unwrap();
        builder.into_inner().unwrap()
    }

    #[tokio::test]
    async fn device_copies_stage_a_safe_leaf_and_keep_the_original_after_cleanup() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("report.pdf");
        fs::write(&path, b"original").unwrap();
        let file = DeviceFile::selected(path.clone()).unwrap();
        let item = Item::device(file, "../notes:copy.pdf");
        let client = Client::new("https://example.invalid", None).unwrap();
        let staged = stage(client, vec![item]).await.unwrap();
        let copy = staged.paths[0].clone();
        assert!(copy.starts_with(staged.directory.path()));
        assert_eq!(copy.file_name().unwrap(), "notes_copy.pdf");
        assert_eq!(fs::read(&copy).unwrap(), b"original");
        drop(staged);
        assert!(!copy.exists());
        assert_eq!(fs::read(path).unwrap(), b"original");
    }

    #[test]
    fn folder_copy_stays_inside_the_selected_directory_and_cleans_up() {
        let dir = private_directory().unwrap();
        let file = dir.path().join("src/sub/note.md");
        let data = archive(tar::EntryType::Regular);
        extract(data.as_slice(), dir.path(), "src").unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"text");
        assert!(extract(data.as_slice(), dir.path(), "src").is_err());
        drop(dir);
        assert!(!file.exists());
    }

    #[test]
    fn extraction_checks_entry_count_and_unpacked_size_before_creating_a_file() {
        let dir = private_directory().unwrap();
        let bytes = archive(tar::EntryType::Regular);
        for (entries, limit) in [(0, 4), (1, 3)] {
            assert!(extract_folder(&bytes[..], dir.path(), "src", entries, limit).is_err());
            assert!(!dir.path().join("src").exists());
        }
        extract_folder(&bytes[..], dir.path(), "src", 1, 4).unwrap();
        assert_eq!(
            fs::read(dir.path().join("src/sub/note.md")).unwrap(),
            b"text"
        );
    }

    #[test]
    fn folder_copy_refuses_links_absolute_paths_and_sibling_writes() {
        let dir = private_directory().unwrap();
        let data = archive(tar::EntryType::Symlink);
        assert!(extract(data.as_slice(), dir.path(), "src").is_err());
        for path in [
            "src/../a",
            "/src/a",
            "sibling/file",
            "src/file:extra",
            "src/aux.txt",
            "src/sub/LPT².tar.gz",
            "src/name\u{202e}fdp.exe",
            "src/sub. ",
            r"src/..\a",
        ] {
            assert!(
                destination(dir.path(), "src", Path::new(path)).is_err(),
                "{path}"
            );
        }
    }
}
