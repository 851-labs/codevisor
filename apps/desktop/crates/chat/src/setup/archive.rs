use anyhow::{Result, ensure};
use desktop_core::{Client, checked};
use desktop_ui::{icon, row};
use gpui::{
    App, Empty, ExternalDragPayload, FileDragPaths, Image, ImageFormat, img, prelude::*, px,
};
use gpui_component::{ActiveTheme, tooltip::Tooltip};
use gpui_kit_assets::IconName;
use reqwest::Method;
use std::{path::PathBuf, sync::Arc};
use tempfile::TempDir;

pub(super) struct Archive {
    directory: TempDir,
    icon: Option<Arc<Image>>,
}

impl Archive {
    pub async fn load(client: Client) -> Result<Self> {
        let directory = tempfile::tempdir()?;
        let bytes = extension_file(&client, "archive").await?;
        ensure!(
            bytes.starts_with(b"PK"),
            "Invalid Chrome extension archive."
        );
        tokio::fs::write(directory.path().join("Codevisor.zip"), bytes).await?;
        let icon = extension_file(&client, "icon")
            .await
            .ok()
            .map(|bytes| Arc::new(Image::from_bytes(ImageFormat::Png, bytes)));
        Ok(Self { directory, icon })
    }

    pub fn chip(&self, cx: &App) -> impl IntoElement {
        row()
            .id("extension-archive")
            .aria_label("Drag the Codevisor extension onto Chrome’s Extensions page")
            .h(px(24.))
            .px(px(8.))
            .gap(px(6.))
            .rounded(px(6.))
            .bg(cx.theme().muted_foreground.opacity(0.16))
            .hover(|s| s.bg(cx.theme().muted_foreground.opacity(0.24)))
            .cursor(gpui::CursorStyle::OpenHand)
            .child(match &self.icon {
                Some(image) => img(image.clone()).size(px(18.)).into_any_element(),
                None => icon(IconName::Puzzle, 18.).into_any_element(),
            })
            .child("Codevisor.zip")
            .tooltip(|w, cx| Tooltip::new("Drag the Codevisor extension into Chrome").build(w, cx))
            .on_drag(
                self.directory.path().join("Codevisor.zip"),
                |_, _, _, cx| cx.new(|_| Empty),
            )
            .external_drag_payload(|path: &PathBuf, _, _| {
                Some(ExternalDragPayload::Files(FileDragPaths::new([(
                    path.clone(),
                    false,
                )])))
            })
    }
}

async fn extension_file(client: &Client, name: &str) -> Result<Vec<u8>> {
    let path = format!("/v1/browser-use/extension/{name}");
    let response = client.request(Method::GET, &path)?.send().await?;
    let mut response = checked(response).await?;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        ensure!(
            bytes.len() + chunk.len() <= 32 * 1024 * 1024,
            "Chrome extension file is too large."
        );
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}
