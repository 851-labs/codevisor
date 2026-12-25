use super::{Kind, load::check_size};
use anyhow::{Result, ensure};
use gpui::Image;
use std::{
    fmt,
    hash::{Hash, Hasher},
    path::{Component, Path, PathBuf, Prefix},
    sync::Arc,
};
use tempfile::{NamedTempFile, TempPath};
use tokio::{
    fs::{self, File},
    io::{AsyncRead, AsyncReadExt, AsyncWriteExt},
};

pub(super) const ATTACHMENT_LIMIT: u64 = 500 * 1024 * 1024;

#[derive(Clone)]
pub struct DeviceFile(Arc<Content>);

enum Content {
    Selected(PathBuf),
    Staged {
        name: String,
        open: Arc<dyn Fn() -> Result<std::fs::File> + Send + Sync>,
    },
    Image(Arc<Image>),
}

impl DeviceFile {
    pub fn selected(path: PathBuf) -> Option<Self> {
        Self::accepts(&path).then(|| Self(Arc::new(Content::Selected(path))))
    }

    pub fn staged(
        name: String,
        open: impl Fn() -> Result<std::fs::File> + Send + Sync + 'static,
    ) -> Option<Self> {
        desktop_core::download_name::is_portable_component(&name).then(|| {
            Self(Arc::new(Content::Staged {
                name,
                open: Arc::new(open),
            }))
        })
    }

    pub fn staged_name(&self) -> Option<&str> {
        match self.0.as_ref() {
            Content::Staged { name, .. } => Some(name),
            _ => None,
        }
    }

    pub fn image(image: Arc<Image>) -> Self {
        Self(Arc::new(Content::Image(image)))
    }

    pub fn supports_thumbnail(&self, kind: Kind) -> bool {
        if kind.is_picture() {
            return true;
        }
        (cfg!(target_os = "macos") || matches!(kind, Kind::Pdf | Kind::Model))
            && self.poster_name(kind).is_some()
    }

    pub(super) fn poster_name(&self, kind: Kind) -> Option<&str> {
        let name = match self.0.as_ref() {
            Content::Selected(path) => path.file_name()?.to_str()?,
            Content::Staged { name, .. } => name,
            Content::Image(_) => return None,
        };
        match kind {
            Kind::Model if super::ModelPoster::supports(name) => Some(name),
            Kind::Video | Kind::Pdf if Kind::media(name) == Some(kind) => Some(name),
            _ => None,
        }
    }

    pub(super) async fn preview_input(&self, kind: Kind) -> Result<Input<'_>> {
        #[cfg(target_os = "macos")]
        if matches!(kind, Kind::Video | Kind::Pdf)
            && let Content::Selected(path) = self.0.as_ref()
        {
            let path = path.clone();
            let file =
                tokio::task::spawn_blocking(move || super::platform::open_local(&path)).await??;
            let file = File::from_std(file);
            let size = file.metadata().await?.len();
            check_size(size, ATTACHMENT_LIMIT)?;
            return Ok(Input {
                size,
                reader: Box::new(file),
            });
        }
        #[cfg(not(target_os = "macos"))]
        let _ = kind;
        self.open().await
    }

    pub fn accepts(path: &Path) -> bool {
        if !path.is_absolute() || path.file_name().is_none() {
            return false;
        }
        if !cfg!(windows) && path.as_os_str().as_encoded_bytes().starts_with(b"//") {
            return false;
        }
        path.components().all(|part| match part {
            Component::Prefix(prefix) => {
                matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_))
            }
            Component::Normal(name) => !cfg!(windows) || !name.as_encoded_bytes().contains(&b':'),
            Component::ParentDir => false,
            Component::RootDir | Component::CurDir => true,
        })
    }

    pub async fn bytes(&self, limit: u64) -> Result<Vec<u8>> {
        self.open().await?.bytes(limit).await
    }

    pub async fn stage(&self, directory: PathBuf) -> Result<TempPath> {
        let input = self.open().await?;
        let temp = tokio::task::spawn_blocking(move || NamedTempFile::new_in(directory)).await??;
        input.stage(temp, ATTACHMENT_LIMIT).await
    }

    pub(super) async fn open(&self) -> Result<Input<'_>> {
        let input = match self.0.as_ref() {
            Content::Selected(path) => open_selected(path).await?,
            Content::Staged { open, .. } => {
                let open = open.clone();
                let file = File::from_std(tokio::task::spawn_blocking(move || open()).await??);
                let meta = file.metadata().await?;
                ensure!(meta.is_file(), "Choose a regular file.");
                Input {
                    size: meta.len(),
                    reader: Box::new(file),
                }
            }
            Content::Image(image) => Input {
                size: image.bytes.len() as u64,
                reader: Box::new(image.bytes.as_slice()),
            },
        };
        check_size(input.size, ATTACHMENT_LIMIT)?;
        Ok(input)
    }
}

async fn open_selected(path: &Path) -> Result<Input<'_>> {
    let info = fs::symlink_metadata(path).await?;
    ensure!(info.is_file(), "Choose a regular file.");
    let file = File::open(path).await?;
    let opened = file.metadata().await?;
    ensure!(opened.is_file(), "Choose a regular file.");
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        ensure!(
            (info.dev(), info.ino()) == (opened.dev(), opened.ino()),
            "The selected file changed."
        );
    }
    Ok(Input {
        size: opened.len(),
        reader: Box::new(file),
    })
}

pub(super) struct Input<'a> {
    pub size: u64,
    reader: Box<dyn AsyncRead + Send + Unpin + 'a>,
}

impl Input<'_> {
    pub(super) async fn bytes(self, limit: u64) -> Result<Vec<u8>> {
        check_size(self.size, limit)?;
        let mut data = Vec::with_capacity(self.size as usize);
        self.reader
            .take(self.size + 1)
            .read_to_end(&mut data)
            .await?;
        ensure!(data.len() as u64 == self.size, "The selected file changed.");
        Ok(data)
    }

    pub(super) async fn stage(self, temp: NamedTempFile, limit: u64) -> Result<TempPath> {
        check_size(self.size, limit)?;
        let (file, path) = temp.into_parts();
        let mut output = File::from_std(file);
        let mut input = self.reader.take(self.size + 1);
        let written = tokio::io::copy(&mut input, &mut output).await?;
        ensure!(written == self.size, "The selected file changed.");
        output.flush().await?;
        Ok(path)
    }
}

impl fmt::Debug for DeviceFile {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("DeviceFile")
    }
}

impl PartialEq for DeviceFile {
    fn eq(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.0, &other.0)
    }
}

impl Eq for DeviceFile {}

impl Hash for DeviceFile {
    fn hash<H: Hasher>(&self, state: &mut H) {
        Arc::as_ptr(&self.0).hash(state);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_absolute_device_selections_are_accepted() {
        for path in [
            "",
            "relative.txt",
            "file:///picked/video.mov",
            "https://example.invalid/a.pdf",
            "//server/share/file.md",
            r"\\server\share\file.md",
            r"\\?\UNC\server\share\file.md",
            r"C:\picked\file.pdf:stream",
            r"C:\picked\..\other.md",
            "/picked/../other.md",
        ] {
            assert!(DeviceFile::selected(path.into()).is_none(), "{path}");
        }
    }

    #[tokio::test]
    async fn bounded_reads_and_transfers_keep_the_original_separate_from_staged_data() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("notes.md");
        fs::write(&path, b"original").await.unwrap();
        let selected = DeviceFile::selected(path.clone()).unwrap();
        assert!(selected.bytes(7).await.is_err());
        assert_eq!(selected.bytes(8).await.unwrap(), b"original");
        let staged = selected.stage(directory.path().to_owned()).await.unwrap();
        let copy = staged.to_path_buf();
        assert_ne!(copy, path);
        fs::write(&path, b"changed").await.unwrap();
        assert_eq!(fs::read(&copy).await.unwrap(), b"original");
        drop(staged);
        assert!(!copy.exists());
        assert_eq!(fs::read(path).await.unwrap(), b"changed");
        let folder = DeviceFile::selected(directory.path().to_owned()).unwrap();
        assert!(folder.bytes(32).await.is_err());
    }

    #[tokio::test]
    async fn staged_files_use_the_guarded_opener_for_every_read_including_native_previews()
    -> Result<()> {
        let directory = tempfile::tempdir()?;
        let path = directory.path().join("source");
        fs::write(&path, b"original").await?;
        for name in ["../x", "AUX", "x:stream", ""] {
            assert!(DeviceFile::staged(name.into(), || unreachable!()).is_none());
        }
        let source = path.clone();
        let file = DeviceFile::staged("Page.pdf".into(), move || Ok(std::fs::File::open(&source)?))
            .unwrap();
        assert_eq!(file.staged_name(), Some("Page.pdf"));
        assert_eq!(file.poster_name(Kind::Pdf), Some("Page.pdf"));
        assert_eq!(file.poster_name(Kind::Video), None);
        assert_eq!(
            file.preview_input(Kind::Pdf).await?.bytes(8).await?,
            b"original"
        );
        assert!(file.bytes(7).await.is_err());
        fs::remove_file(path).await?;
        assert!(file.preview_input(Kind::Pdf).await.is_err());
        assert!(file.bytes(8).await.is_err());
        assert!(file.stage(directory.path().to_owned()).await.is_err());
        Ok(())
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_link_at_the_selected_path_is_never_followed() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("picked.md");
        let selected = DeviceFile::selected(path.clone()).unwrap();
        let other = directory.path().join("other.md");
        fs::write(&other, b"other").await.unwrap();
        std::os::unix::fs::symlink(other, path).unwrap();
        assert!(selected.bytes(32).await.is_err());
    }
}
