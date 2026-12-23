use crate::{paths, transfer};
use anyhow::{Context as _, Result, ensure};
use desktop_core::Client;
use gpui::{App, Context, Global};
use std::{
    fs, io,
    path::{Component, Path, PathBuf},
};
use tempfile::TempDir;

pub(crate) struct Item {
    url: String,
    name: String,
    folder: bool,
}

impl Item {
    pub fn file(url: String, name: &str) -> Self {
        Self {
            url,
            name: transfer::suggested_name(name),
            folder: false,
        }
    }

    pub fn entry(path: &str, name: &str, folder: bool) -> Self {
        let resource = if folder { "archive" } else { "file" };
        Self {
            url: paths::fs(resource, path),
            name: name.to_owned(),
            folder,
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

pub fn copy<T: 'static>(
    client: Client,
    items: Vec<Item>,
    cx: &mut Context<T>,
    finish: impl FnOnce(&mut T, Option<String>) + 'static,
) {
    if items.is_empty() {
        return;
    }
    invalidate(cx);
    let generation = cx.global::<Clipboard>().generation;
    desktop_ui::run(cx, stage(client, items), move |view, result, cx| {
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
    fn publish(&mut self, files: Staged) -> Result<()> {
        if self.handle.is_none() {
            self.handle = Some(arboard::Clipboard::new()?);
        }
        self.handle
            .as_mut()
            .context("Clipboard unavailable")?
            .set()
            .file_list(&files.paths)?;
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
        if item.folder {
            let path = directory.path().join(format!("{index}.tar"));
            let archive = transfer::save(client.clone(), item.url, path).await?;
            tokio::task::spawn_blocking(move || {
                let file = fs::File::open(&archive)?;
                extract(file, &parent, &item.name)?;
                fs::remove_file(archive)?;
                Ok::<_, anyhow::Error>(())
            })
            .await??;
        } else {
            transfer::save(client.clone(), item.url, target.clone()).await?;
        }
        paths.push(target);
    }
    Ok(Staged { directory, paths })
}

fn safe_name(name: &str) -> bool {
    paths::valid_leaf(name)
        && !name.contains(':')
        && !name.ends_with([' ', '.'])
        && !name.chars().any(char::is_control)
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
    let mut archive = tar::Archive::new(reader);
    for entry in archive.entries()? {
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
            fs::create_dir_all(target.parent().context("Missing folder")?)?;
            let mut file = fs::File::create_new(target)?;
            io::copy(&mut entry, &mut file)?;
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
    fn folder_copy_refuses_links_absolute_paths_and_sibling_writes() {
        let dir = private_directory().unwrap();
        let data = archive(tar::EntryType::Symlink);
        assert!(extract(data.as_slice(), dir.path(), "src").is_err());
        for path in [
            "src/../a",
            "/src/a",
            "sibling/file",
            "src/file:extra",
            r"src/..\a",
        ] {
            assert!(
                destination(dir.path(), "src", Path::new(path)).is_err(),
                "{path}"
            );
        }
    }
}
