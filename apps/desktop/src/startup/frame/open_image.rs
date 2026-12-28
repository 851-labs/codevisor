use super::Frame;
use anyhow::{Context as _, Result, ensure};
use desktop_core::{
    Client,
    navigation::{Checkout, Machine, Pane, Workspace},
    sync::verified_navigation,
};
use serde::{Deserialize, Deserializer};
use std::{
    cell::OnceCell,
    path::Path,
    sync::{Arc, OnceLock},
};

mod files;

#[derive(Clone, Default)]
pub(crate) struct RegisteredFile(Arc<OnceLock<Option<RegisteredImage>>>);

#[derive(PartialEq, Eq)]
struct RegisteredImage {
    pane: Pane,
    project: String,
    created_at: String,
    checkout: String,
    root: String,
    file: files::LocalImage,
}

impl RegisteredFile {
    pub(crate) fn verify_target(
        &self,
        pane: &Pane,
        workspace: &Workspace,
        owner: Option<&Checkout>,
    ) -> Result<()> {
        let current = if let Some(checkout) = owner {
            Some(RegisteredImage {
                pane: pane.clone(),
                project: workspace.project_id.clone(),
                created_at: workspace.created_at.clone(),
                checkout: checkout.id.clone(),
                root: checkout.path.clone(),
                file: files::LocalImage::open(&checkout.path, pane)?,
            })
        } else {
            None
        };
        if let Some(original) = self.0.get() {
            ensure!(
                *original == current,
                "The selected image or its checkout changed during capture."
            );
        } else {
            ensure!(
                self.0.set(current).is_ok(),
                "The selected image was already captured."
            );
        }
        Ok(())
    }
}

impl Frame {
    pub(super) async fn verify_images(&self, client: &Client, machine: &Machine) -> Result<()> {
        if let Some(image) = &self.open_image {
            image.selected()?.verify_files()?;
        }
        if matches!(self.registered_file.0.get(), Some(Some(_))) {
            let nav = verified_navigation(client.clone(), machine).await?;
            self.verify_registered_image(&nav, &machine.id)?;
        }
        Ok(())
    }
}

const MAX_NAME_BYTES: usize = 255;

#[derive(Clone)]
pub(crate) struct OpenImage {
    name: String,
    tab: OnceCell<Arc<ImageTab>>,
}

pub(crate) struct ImageTab {
    pub anchor: Pane,
    pub pane: Pane,
    pub root: String,
    files: files::Siblings,
}

pub(super) fn request<'de, D: Deserializer<'de>>(input: D) -> Result<Option<OpenImage>, D::Error> {
    OpenImage::new(String::deserialize(input)?)
        .map(Some)
        .map_err(serde::de::Error::custom)
}

impl OpenImage {
    pub(crate) fn new(name: String) -> Result<Self> {
        ensure!(
            name.len() <= MAX_NAME_BYTES
                && name.trim() == name
                && !name.starts_with('.')
                && !name.chars().any(forbidden)
                && Path::new(&name)
                    .extension()
                    .and_then(|ext| ext.to_str())
                    .is_some_and(|ext| {
                        matches!(
                            ext.to_ascii_lowercase().as_str(),
                            "png" | "jpg" | "jpeg" | "webp"
                        )
                    }),
            "--open-image needs one visible PNG, JPG, JPEG or WebP basename up to 255 bytes."
        );
        Ok(Self {
            name,
            tab: OnceCell::new(),
        })
    }

    pub(super) fn validate_request(&self, frame: &Frame, bytes: &[u8]) -> Result<()> {
        let id = frame
            .file
            .context("--open-image requires --tab file:<pane UUID>.")?;
        let input: serde_json::Value = serde_json::from_slice(bytes)?;
        ensure!(
            input["file"]
                .as_str()
                .is_some_and(|value| value.eq_ignore_ascii_case(&id.to_string()))
                && input.get("tab").is_none()
                && frame.port != 0
                && (1..=i32::MAX as u32).contains(&frame.pid)
                && !frame.boot_id.trim().is_empty()
                && frame.boot_id.len() <= 256
                && !frame.boot_id.contains(char::is_control),
            "--open-image requires one worktree and one --tab file:<pane UUID>."
        );
        Ok(())
    }

    pub(crate) fn name(&self) -> &str {
        &self.name
    }

    pub(crate) fn path(&self, anchor: &Pane) -> Result<String> {
        let path = anchor
            .resource_id
            .as_deref()
            .context("Missing anchor file.")?;
        let parent = Path::new(path)
            .parent()
            .context("Missing anchor directory.")?;
        let sibling = parent.join(&self.name);
        ensure!(
            sibling.is_absolute() && sibling.parent() == Some(parent),
            "Expected an image beside the anchor file."
        );
        sibling
            .into_os_string()
            .into_string()
            .map_err(|_| anyhow::anyhow!("Invalid image path."))
    }

    pub(crate) fn select(&self, anchor: &Pane, root: &str, pane: Pane) -> Result<&ImageTab> {
        let files = files::Siblings::open(root, anchor, &pane)?;
        let tab = ImageTab {
            anchor: anchor.clone(),
            pane,
            root: root.to_owned(),
            files,
        };
        ensure!(
            self.tab.set(Arc::new(tab)).is_ok(),
            "The image was already opened."
        );
        self.selected()
    }

    pub(crate) fn selected(&self) -> Result<&ImageTab> {
        self.tab
            .get()
            .map(Arc::as_ref)
            .context("Missing the temporary image tab.")
    }
}

impl ImageTab {
    pub(crate) fn verify_files(&self) -> Result<()> {
        self.files.verify(&self.root, &self.anchor, &self.pane)
    }
}

fn forbidden(c: char) -> bool {
    c.is_control()
        || matches!(
            c,
            '/' | '\\' | ':' | '\u{00ad}' | '\u{061c}' | '\u{200b}' | '\u{200e}' | '\u{200f}'
                | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}'
        )
}
