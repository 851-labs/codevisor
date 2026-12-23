use crate::{api::Attachment, output::Output, pictures::Source};
use anyhow::{Result, ensure};
use desktop_core::Client;
use std::sync::Arc;

impl Attachment {
    pub fn captured(file: &serde_json::Value) -> Option<Self> {
        let id = file["fileId"]
            .as_str()
            .filter(|id| crate::media::valid_id(id))?;
        Some(Self {
            file_id: id.into(),
            name: file["name"].as_str().unwrap_or("File").into(),
            mime_type: file["mimeType"]
                .as_str()
                .unwrap_or("application/octet-stream")
                .into(),
            kind: file["kind"].as_str().unwrap_or("file").into(),
            size_bytes: file["sizeBytes"].as_u64().unwrap_or_default(),
        })
    }
}

const TEXT_LIMIT: usize = 2 * 1024 * 1024;

#[derive(Clone, Debug)]
pub(crate) struct File {
    pub source: Source,
    pub name: String,
    pub visual: Option<Visual>,
    pub bytes: u64,
    text: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Visual {
    Image,
    Pdf,
    Video,
}

impl File {
    pub(crate) fn previewable(&self) -> bool {
        self.visual.is_some() || self.text
    }

    pub(crate) fn attachment(file: &Attachment) -> Self {
        let visual = if file.kind == "image" {
            Some(Visual::Image)
        } else {
            visual(&file.name, &file.mime_type)
        };
        Self {
            source: Source::File(file.file_id.clone()),
            name: file.name.clone(),
            visual,
            bytes: file.size_bytes,
            text: is_text(&file.name, &file.mime_type),
        }
    }

    pub(crate) fn named(id: String, name: String) -> Self {
        Self {
            source: Source::File(id),
            visual: visual(&name, ""),
            text: is_text(&name, ""),
            bytes: 0,
            name,
        }
    }

    pub fn inline(uri: Arc<str>) -> Self {
        let extension = uri
            .strip_prefix("data:image/")
            .and_then(|s| s.split_once(';'))
            .map_or("png", |(mime, _)| match mime {
                "jpeg" => "jpg",
                "gif" => "gif",
                "webp" => "webp",
                "svg+xml" => "svg",
                "bmp" => "bmp",
                "tiff" => "tiff",
                _ => "png",
            });
        Self {
            source: Source::Inline(uri),
            name: format!("Image.{extension}"),
            visual: Some(Visual::Image),
            text: false,
            bytes: 0,
        }
    }
}

pub(super) fn visual(name: &str, mime: &str) -> Option<Visual> {
    let extension = name
        .rsplit_once('.')
        .map_or(String::new(), |(_, ext)| ext.to_ascii_lowercase());
    match extension.as_str() {
        _ if mime.starts_with("image/") => Some(Visual::Image),
        _ if mime.starts_with("video/") => Some(Visual::Video),
        _ if mime == "application/pdf" => Some(Visual::Pdf),
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp" | "tif" | "tiff" | "heic" | "heif"
        | "svg" | "ico" => Some(Visual::Image),
        "pdf" => Some(Visual::Pdf),
        "mp4" | "mov" | "webm" | "m4v" => Some(Visual::Video),
        _ => None,
    }
}

fn is_text(name: &str, mime: &str) -> bool {
    mime.starts_with("text/")
        || matches!(
            mime,
            "application/json" | "application/xml" | "application/javascript"
        )
        || matches!(
            name.rsplit('.')
                .next()
                .unwrap_or("")
                .to_ascii_lowercase()
                .as_str(),
            "txt"
                | "md"
                | "markdown"
                | "csv"
                | "tsv"
                | "log"
                | "json"
                | "yaml"
                | "yml"
                | "toml"
                | "ini"
                | "xml"
                | "html"
                | "css"
                | "rs"
                | "ts"
                | "tsx"
                | "js"
                | "jsx"
                | "py"
                | "swift"
                | "sh"
                | "go"
                | "java"
                | "c"
                | "cpp"
                | "h"
                | "sql"
                | "diff"
                | "patch"
        )
}

pub(crate) fn language(path: &str) -> &str {
    let extension = path.rsplit_once('.').map_or("", |(_, ext)| ext);
    match extension {
        "rs" => "rust",
        "py" => "python",
        "js" => "javascript",
        "ts" => "typescript",
        "sh" => "bash",
        ext if ext.len() <= 16 && ext.bytes().all(|b| b.is_ascii_alphanumeric()) => ext,
        _ => "",
    }
}

impl File {
    pub async fn document(&self, client: &Client) -> Result<Output> {
        let Source::File(id) = &self.source else {
            anyhow::bail!("Unsupported file")
        };
        ensure!(
            self.bytes <= TEXT_LIMIT as u64,
            "Document too large to preview"
        );
        let response = Source::response(client, id, false).await?;
        self.document_body(Source::bytes(response, TEXT_LIMIT).await?)
    }

    fn document_body(&self, bytes: Vec<u8>) -> Result<Output> {
        ensure!(!bytes.contains(&0), "Binary document");
        let text = String::from_utf8(bytes)?;
        Ok(Output::new("Contents", text, language(&self.name)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn source_documents_keep_original_bytes_and_reject_binary_content() {
        let file = File::named("test".into(), "notes.rs".into());
        let code = "// 🦐\nfn main() {}\n";
        assert!(file.previewable());
        assert_eq!(
            file.document_body(code.as_bytes().to_vec()).unwrap().text,
            code
        );
        assert!(file.document_body(vec![0, 1]).is_err());
        assert!(file.document_body(vec![0xff]).is_err());
        assert!(!File::named("zip".into(), "a.zip".into()).previewable());
    }
}
