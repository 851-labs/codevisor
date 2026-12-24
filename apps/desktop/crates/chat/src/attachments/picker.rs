use super::Chip;
use anyhow::{Context as _, Result, anyhow, ensure};
use desktop_core::download_name::is_portable_component;
use desktop_transcript::ComposerFile;
use gpui::{
    App, AppContext, Entity, EntityId, PathPromptOptions, PromptButton, PromptLevel, WeakEntity,
};
use std::path::PathBuf;

const CHANGED: &str = "The attachments changed. Try again.";

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct MissingFile {
    id: EntityId,
    name: String,
}

impl MissingFile {
    pub(crate) fn from_chip(file: &Entity<Chip>, cx: &App) -> Option<Self> {
        let chip = file.read(cx);
        chip.needs_file().then(|| Self {
            id: file.entity_id(),
            name: chip
                .original
                .as_ref()
                .and_then(super::Upload::staged)
                .map_or_else(|| chip.display_name().to_owned(), |file| file.name.clone()),
        })
    }
}

pub(crate) enum Reattach {
    Compose,
    Retry,
}

impl Reattach {
    pub(crate) async fn choose<T: 'static>(
        self,
        expected: &[MissingFile],
        owner: &WeakEntity<T>,
        cx: &mut impl AppContext,
        current: impl Fn(&mut T, &App) -> bool,
    ) -> Result<Option<Vec<PathBuf>>> {
        let names: Vec<_> = expected.iter().map(|file| file.name.clone()).collect();
        ensure!(
            !names.is_empty() && names.iter().all(|name| is_portable_component(name)),
            "The saved attachment name is invalid. Remove it and attach the file again."
        );
        let label = names.join("”, “");
        let picker = owner
            .update(cx, |this, cx| {
                current(this, cx).then(|| {
                    desktop_ui::prompt_for_paths(
                        cx,
                        PathPromptOptions {
                            files: true,
                            directories: false,
                            multiple: names.len() > 1,
                            prompt: Some(format!("Choose “{label}”").into()),
                        },
                    )
                })
            })?
            .context(CHANGED)?;
        let Some(paths) = picker_result(picker.await)? else {
            return Ok(None);
        };
        let paths = selected_files(&names, paths)?;
        let action = match self {
            Self::Compose => "Upload",
            Self::Retry => "Upload and Retry",
        };
        let confirm = owner.update_in(cx, |this, window, cx| -> Result<_> {
            ensure!(current(this, cx), CHANGED);
            ensure!(!window.has_active_prompt(), "Close the other dialog and try again.");
            Ok(window.prompt(
                PromptLevel::Warning,
                &format!("Upload “{label}” to this chat?"),
                Some("The original attachment is unavailable. Check that you selected the right file before uploading."),
                &[PromptButton::cancel("Cancel"), PromptButton::new(action)],
                cx,
            ))
        }).context("Couldn’t confirm the selected files. Reopen the chat and try again.")??;
        let choice = confirm
            .await
            .context("Couldn’t confirm the selected files. Try again.")?;
        Ok((choice == 1).then_some(paths))
    }
}

pub(super) fn picker_result(
    result: Result<Result<Option<Vec<PathBuf>>>>,
) -> Result<Option<Vec<PathBuf>>> {
    let selection = result
        .map_err(|error| anyhow!("The file picker closed unexpectedly. Try again. {error:#}"))?
        .map_err(|error| anyhow!("The file picker is unavailable. {error:#}"))?;
    ensure!(
        selection.as_ref().is_none_or(|paths| !paths.is_empty()),
        "Choose a file on this device."
    );
    Ok(selection)
}

fn selected_files(missing: &[String], mut paths: Vec<PathBuf>) -> Result<Vec<PathBuf>> {
    ensure!(
        paths.len() == missing.len() && paths.iter().all(|path| ComposerFile::accepts_path(path)),
        "Choose {} on this device to finish uploading.",
        missing.join(", ")
    );
    missing
        .iter()
        .map(|name| {
            let index = paths
                .iter()
                .position(|path| {
                    path.file_name().and_then(|leaf| leaf.to_str()) == Some(name.as_str())
                })
                .with_context(|| format!("Choose “{name}” to replace the missing attachment."))?;
            Ok(paths.remove(index))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replacement_uploads_require_a_complete_selection_and_preserve_file_order() {
        let root = if cfg!(windows) {
            r"C:\picked"
        } else {
            "/picked"
        };
        let first = PathBuf::from(root).join("first.png");
        let last = PathBuf::from(root).join("last.png");
        let names = ["first.png".to_owned(), "last.png".to_owned()];
        assert!(selected_files(&names, vec![first.clone()]).is_err());
        assert!(selected_files(&names, vec![first.clone(), "relative.png".into()]).is_err());
        for invalid in [
            "wrong.png",
            "LAST.png",
            "last.png.exe",
            "first.png",
            "../last.png",
        ] {
            let result = selected_files(
                &names,
                vec![first.clone(), PathBuf::from(root).join(invalid)],
            );
            assert!(
                result.unwrap_err().to_string().contains("last.png"),
                "{invalid}"
            );
        }
        assert!(selected_files(&names[..1], vec![last.clone()]).is_err());
        assert_eq!(
            selected_files(&names, vec![last.clone(), first.clone()]).unwrap(),
            [first, last]
        );
    }

    #[test]
    fn picker_cancellation_is_distinct_from_a_closed_channel_or_missing_portal() {
        assert!(picker_result(Ok(Ok(None))).unwrap().is_none());
        assert!(picker_result(Ok(Ok(Some(Vec::new())))).is_err());
        let disconnected = picker_result(Err(anyhow!("cancelled channel"))).unwrap_err();
        assert!(disconnected.to_string().contains("file picker"));
        let portal = anyhow!("xdg-desktop-portal is missing").context("Open File");
        let error = picker_result(Ok(Err(portal))).unwrap_err().to_string();
        assert!(error.contains("file picker"));
        assert!(error.contains("xdg-desktop-portal"));
    }
}
