use anyhow::{Context, Result, ensure};
use gpui::{Image, ImageFormat};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::fs;
use tokio::io::AsyncReadExt;
use uuid::Uuid;

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StagedFile {
    pub id: Uuid,
    pub name: String,
}

impl StagedFile {
    pub async fn path(&self, directory: &Path) -> Result<PathBuf> {
        ensure!(
            Path::new(&self.name)
                .file_name()
                .is_some_and(|name| name == self.name.as_str())
                && !self.name.contains(['/', '\\']),
            "Invalid attachment name."
        );
        let parent = directory.join(self.id.to_string());
        let file = parent.join(&self.name);
        ensure!(
            fs::symlink_metadata(&parent)
                .await
                .is_ok_and(|m| m.is_dir())
                && fs::symlink_metadata(&file).await.is_ok_and(|m| m.is_file()),
            "Reattach {} before sending.",
            self.name
        );
        Ok(file)
    }

    pub fn discard(&self, directory: &Path) {
        let parent = directory.join(self.id.to_string());
        desktop_core::spawn(async move {
            let _ = fs::remove_dir_all(parent).await;
        });
    }
}

const MAX_BYTES: u64 = 500 * 1024 * 1024;
const MAX_PREVIEW_BYTES: u64 = 32 * 1024 * 1024;
const TEXT_BYTES: u64 = 32 * 1024;

pub(super) enum Source {
    File(PathBuf),
    Image(Image),
}

impl From<PathBuf> for Source {
    fn from(path: PathBuf) -> Self {
        Self::File(path)
    }
}

pub(super) enum Preview {
    Picture(Arc<Image>),
    Text(String),
    File(u64),
    Unavailable,
}

impl StagedFile {
    pub(super) async fn preview(&self, directory: &Path) -> Result<Preview> {
        let path = self.path(directory).await?;
        let file = fs::File::open(&path).await?;
        let size = file.metadata().await?.len();
        let mut bytes = Vec::new();
        if let Some(format) = image_format(&path) {
            if size > MAX_PREVIEW_BYTES {
                return Ok(Preview::File(size));
            }
            file.take(MAX_PREVIEW_BYTES).read_to_end(&mut bytes).await?;
            return Ok(Preview::Picture(Arc::new(Image::from_bytes(format, bytes))));
        }
        file.take(TEXT_BYTES).read_to_end(&mut bytes).await?;
        if !bytes.contains(&0)
            && let Ok(mut text) = String::from_utf8(bytes)
        {
            if size > TEXT_BYTES {
                text.push_str("\n…");
            }
            return Ok(Preview::Text(text));
        }
        Ok(Preview::File(size))
    }
}

pub(super) fn image_format(path: &Path) -> Option<ImageFormat> {
    let extension = path.extension()?.to_str()?.to_ascii_lowercase();
    Some(match extension.as_str() {
        "jpg" | "jpeg" => ImageFormat::Jpeg,
        "png" => ImageFormat::Png,
        "webp" => ImageFormat::Webp,
        "gif" => ImageFormat::Gif,
        "bmp" => ImageFormat::Bmp,
        "tif" | "tiff" => ImageFormat::Tiff,
        "ico" => ImageFormat::Ico,
        "pnm" | "ppm" | "pgm" | "pbm" => ImageFormat::Pnm,
        "svg" => ImageFormat::Svg,
        _ => return None,
    })
}

pub(super) async fn stage(
    directory: PathBuf,
    sources: Vec<impl Into<Source>>,
) -> Result<Vec<StagedFile>> {
    fs::create_dir_all(&directory).await?;
    let mut staged = Vec::new();
    for source in sources {
        match copy(source.into(), &directory).await {
            Ok(file) => staged.push(file),
            Err(error) => {
                for file in staged {
                    file.discard(&directory);
                }
                return Err(error);
            }
        }
    }
    Ok(staged)
}

async fn copy(source: Source, directory: &Path) -> Result<StagedFile> {
    let (name, size) = match &source {
        Source::File(path) => {
            let name = path
                .file_name()
                .and_then(|n| n.to_str())
                .context("Choose a file to attach.")?;
            ensure!(!name.contains(['/', '\\']), "Invalid attachment name.");
            let metadata = fs::metadata(path).await?;
            ensure!(metadata.is_file(), "Choose a regular file.");
            (name.to_owned(), metadata.len())
        }
        Source::Image(image) => (
            format!("Pasted Image.{}", image.format.extension()),
            image.bytes.len() as u64,
        ),
    };
    ensure!(size <= MAX_BYTES, "Choose a file smaller than 500 MB.");
    let id = Uuid::new_v4();
    let dest = directory.join(id.to_string());
    fs::create_dir(&dest).await?;
    let file = dest.join(&name);
    let result = match source {
        Source::File(path) => fs::copy(path, file).await.map(|_| ()),
        Source::Image(image) => fs::write(file, image.bytes).await,
    };
    if let Err(error) = result {
        let _ = fs::remove_dir_all(dest).await;
        return Err(error.into());
    }
    Ok(StagedFile { id, name })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn mixed_pastes_keep_the_image_format_and_preview_the_staged_snapshot() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path().join("attachments");
        let path = temp.path().join("note.txt");
        fs::write(&path, "draft note").await?;
        let image = Image::from_bytes(ImageFormat::Svg, br#"<svg width="1" height="1"/>"#.to_vec());
        let files = stage(
            root.clone(),
            vec![Source::Image(image.clone()), Source::File(path.clone())],
        )
        .await?;
        fs::remove_file(path).await?;
        assert_eq!(files[0].name, "Pasted Image.svg");
        let Preview::Picture(preview) = files[0].preview(&root).await? else {
            panic!("Missing image preview")
        };
        assert_eq!(preview.format, image.format);
        assert_eq!(preview.bytes, image.bytes);
        assert!(
            matches!(files[1].preview(&root).await?,Preview::Text(text) if text == "draft note")
        );
        Ok(())
    }

    #[tokio::test]
    async fn staging_survives_source_changes_and_rejects_escaping_names() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let source = temp.path().join("notes.txt");
        fs::write(&source, "before").await?;
        let root = temp.path().join("attachments");
        let mut file = stage(root.clone(), vec![source.clone()]).await?.remove(0);
        fs::write(&source, "after").await?;
        assert_eq!(fs::read_to_string(file.path(&root).await?).await?, "before");
        for invalid in ["../../notes.txt", "..\\notes.txt", "/tmp/notes.txt", ".."] {
            file.name = invalid.into();
            assert!(file.path(&root).await.is_err());
        }
        Ok(())
    }
}
