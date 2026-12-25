use std::path::Path;

use anyhow::{Context, Result, ensure};
use desktop_core::{Client, checked, segment};
use reqwest::{Body, Method, header};
use tokio::fs::File;

use crate::session::Attachment;

pub(crate) const MAX_BYTES: u64 = 500 * 1024 * 1024;
pub(crate) const MAX_FILES: usize = 10;
pub(crate) const RUNNER_ATTACHMENTS_UNAVAILABLE: &str = "This runner can’t send attachments.";

pub async fn upload_staged(client: &Client, name: &str, file: File) -> Result<serde_json::Value> {
    ensure!(
        desktop_core::download_name::is_portable_component(name),
        "Choose a file with a valid name."
    );
    Ok(serde_json::to_value(send_file(client, name, file).await?)?)
}

pub(crate) async fn upload_file(client: &Client, path: &Path) -> Result<Attachment> {
    ensure!(!client.is_runner(), RUNNER_ATTACHMENTS_UNAVAILABLE);
    let name = path
        .file_name()
        .context("Choose a file to attach.")?
        .to_string_lossy();
    let metadata = tokio::fs::metadata(path).await?;
    ensure!(metadata.is_file(), "Choose a regular file to attach.");
    send_file(client, &name, File::open(path).await?).await
}

pub(crate) async fn send_file(client: &Client, name: &str, file: File) -> Result<Attachment> {
    ensure!(!client.is_runner(), RUNNER_ATTACHMENTS_UNAVAILABLE);
    let metadata = file.metadata().await?;
    ensure!(metadata.is_file(), "Choose a regular file to attach.");
    validate_size(metadata.len())?;
    let mime = mime_guess::from_path(name).first_or_octet_stream();
    send(client, name, mime.as_ref(), metadata.len(), file.into()).await
}

pub(crate) async fn upload_image(
    client: &Client,
    name: &str,
    image: &gpui::Image,
) -> Result<Attachment> {
    ensure!(!client.is_runner(), RUNNER_ATTACHMENTS_UNAVAILABLE);
    let size = image.bytes.len() as u64;
    validate_size(size)?;
    send(
        client,
        name,
        image.format.mime_type(),
        size,
        image.bytes.clone().into(),
    )
    .await
}

fn validate_size(size: u64) -> Result<()> {
    ensure!(size <= MAX_BYTES, "Choose a file smaller than 500 MB.");
    Ok(())
}

async fn send(
    client: &Client,
    name: &str,
    mime: &str,
    size: u64,
    body: Body,
) -> Result<Attachment> {
    let response = client
        .request(Method::POST, &format!("/v1/files?name={}", segment(name)))?
        .header(header::CONTENT_TYPE, mime)
        .header(header::CONTENT_LENGTH, size)
        .body(body)
        .send()
        .await
        .map_err(|err| err.without_url())?;
    Ok(checked(response).await?.json().await?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn metadata_becomes_a_prompt_reference_without_server_fields() {
        let file: Attachment = serde_json::from_value(json!({
            "id":"file-1","name":"my photo.png","mimeType":"image/png","sizeBytes":492,
            "kind":"image","sha256":"hash","createdAt":"2026-10-10"
        }))
        .unwrap();
        assert_eq!(
            serde_json::to_value(file).unwrap(),
            json!({
                "fileId":"file-1","name":"my photo.png","mimeType":"image/png","sizeBytes":492,"kind":"image"
            })
        );
    }
}
