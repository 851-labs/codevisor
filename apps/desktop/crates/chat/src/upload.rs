use std::path::Path;

use anyhow::{Context, Result, ensure};
use desktop_core::{Client, checked, segment};
use reqwest::{Body, Method, header};
use tokio::fs::File;

use crate::session::Attachment;

pub(crate) const MAX_BYTES: u64 = 500 * 1024 * 1024;
pub const MAX_FILES: usize = 10;
pub(crate) const RUNNER_ATTACHMENTS_UNAVAILABLE: &str = "This runner can’t send attachments.";
const SERVER_PARTIAL_SUFFIX_BYTES: usize = 45;
const MAX_WIRE_NAME_BYTES: usize = 255 - SERVER_PARTIAL_SUFFIX_BYTES;
const MAX_EXTENSION_BYTES: usize = 32;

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
        .request(
            Method::POST,
            &format!("/v1/files?name={}", encoded_name(name)),
        )?
        .header(header::CONTENT_TYPE, mime)
        .header(header::CONTENT_LENGTH, size)
        .body(body)
        .send()
        .await
        .map_err(|err| err.without_url())?;
    Ok(checked(response).await?.json().await?)
}

fn encoded_name(name: &str) -> String {
    if name.len() <= MAX_WIRE_NAME_BYTES {
        return segment(name);
    }

    let suffix = match name.rsplit_once('.') {
        Some((stem, ext)) if (1..=MAX_EXTENSION_BYTES).contains(&ext.len()) => &name[stem.len()..],
        _ => "",
    };
    let budget = MAX_WIRE_NAME_BYTES - "…".len() - suffix.len();
    let prefix = &name[..name.floor_char_boundary(budget)];
    segment(&format!("{prefix}…{suffix}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn uploaded_name(name: &str) -> String {
        let query = format!("name={}", encoded_name(name));
        url::form_urlencoded::parse(query.as_bytes())
            .next()
            .unwrap()
            .1
            .into_owned()
    }

    #[test]
    fn upload_names_leave_room_for_the_server_partial_file() {
        let at_limit = format!("{}.png", "a".repeat(206));
        assert_eq!(uploaded_name(&at_limit), at_limit);

        for bytes in [211, 255] {
            let name = format!("{}.png", "a".repeat(bytes - 4));
            let uploaded = uploaded_name(&name);
            assert_eq!(uploaded.len(), 210);
            assert_eq!(uploaded, format!("{}….png", "a".repeat(203)));
        }
        assert_eq!(
            uploaded_name(&"a".repeat(211)),
            format!("{}…", "a".repeat(207))
        );
    }

    #[test]
    fn unicode_names_are_shortened_before_query_encoding() {
        let prefix = format!("a+b &{}", "界".repeat(64));
        let name = format!("{prefix}📷more.画像");
        assert_eq!(uploaded_name(&name), format!("{prefix}….画像"));
    }

    #[test]
    fn only_complete_extensions_up_to_32_bytes_follow_the_ellipsis() {
        let extension = "é".repeat(16);
        let name = format!("{}.{}", "a".repeat(200), extension);
        assert_eq!(
            uploaded_name(&name),
            format!("{}….{extension}", "a".repeat(174))
        );

        let prefix = format!("{}.exe", "a".repeat(203));
        let name = format!("{prefix}{}", "b".repeat(30));
        assert_eq!(uploaded_name(&name), format!("{prefix}…"));
    }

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
