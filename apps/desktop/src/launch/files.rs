use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tokio::fs;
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

pub async fn stage(directory: PathBuf, paths: Vec<PathBuf>) -> Result<Vec<StagedFile>> {
    fs::create_dir_all(&directory).await?;
    let mut staged = Vec::new();
    for path in paths {
        match copy(&path, &directory).await {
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

async fn copy(path: &Path, directory: &Path) -> Result<StagedFile> {
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .context("Choose a file to attach.")?;
    ensure!(!name.contains(['/', '\\']), "Invalid attachment name.");
    let metadata = fs::metadata(path).await?;
    ensure!(metadata.is_file(), "Choose a regular file.");
    ensure!(
        metadata.len() <= 500 * 1024 * 1024,
        "Choose a file smaller than 500 MB."
    );
    let id = Uuid::new_v4();
    let dest = directory.join(id.to_string());
    fs::create_dir(&dest).await?;
    if let Err(error) = fs::copy(path, dest.join(name)).await {
        let _ = fs::remove_dir_all(dest).await;
        return Err(error.into());
    }
    Ok(StagedFile {
        id,
        name: name.into(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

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
