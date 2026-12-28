use crate::{api::Attachment, pictures::Source, previews::Thumbnail};
use anyhow::{Result, ensure};
use desktop_core::Client;
use desktop_media::{
    attachment_target,
    preview::{self, Kind, Request, typed_name},
};
use std::sync::Arc;

impl Attachment {
    pub(crate) fn captured(file: &serde_json::Value) -> Option<Self> {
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

const TEXT_LIMIT: usize = 4 * 1024 * 1024;

#[derive(Clone, Debug)]
pub(crate) struct File {
    pub source: Source,
    pub name: String,
    pub preview: Preview,
    pub bytes: u64,
    pub line: Option<u32>,
    attachment: Option<Arc<Attachment>>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Preview {
    Media(Kind),
    Text,
    None,
}

impl File {
    pub fn previewable(&self) -> bool {
        self.preview != Preview::None
    }

    pub fn is_image(&self) -> bool {
        matches!(self.preview, Preview::Media(kind) if kind.is_picture())
    }

    pub fn visual(&self) -> Option<Kind> {
        match self.preview {
            Preview::Media(kind) if kind.is_picture() => Some(Kind::Image),
            Preview::Media(kind @ (Kind::Pdf | Kind::Video)) => Some(kind),
            Preview::Media(Kind::Model) if self.model_poster().is_some() => Some(Kind::Model),
            _ => None,
        }
    }

    pub fn thumbnail_key(&self) -> Thumbnail {
        match self.model_poster() {
            Some(poster) => Thumbnail::Model(poster),
            None => Thumbnail::Media(self.source.clone(), self.name.clone()),
        }
    }

    pub fn model_poster(&self) -> Option<preview::ModelPoster> {
        let attachment = self.attachment.as_ref()?;
        let Source::File(id) = &self.source else {
            return None;
        };
        if self.preview != Preview::Media(Kind::Model)
            || attachment.kind != "file"
            || id != &attachment.file_id
        {
            return None;
        }
        preview::ModelPoster::uploaded(id, &self.name, &attachment.mime_type, attachment.size_bytes)
    }

    pub fn attachment(file: &Attachment) -> Self {
        let mut original = Self::typed(
            Source::File(file.file_id.clone()),
            &file.name,
            &file.mime_type,
            file.kind == "image",
        );
        original.bytes = file.size_bytes;
        original.attachment = Some(Arc::new(file.clone()));
        original
    }

    pub fn device(file: preview::DeviceFile, name: &str, mime: &str) -> Self {
        Self::typed(Source::Device(file), name, mime, false)
    }

    fn typed(source: Source, name: &str, mime: &str, image: bool) -> Self {
        let mime = mime
            .split(';')
            .next()
            .unwrap_or_default()
            .trim()
            .to_ascii_lowercase();
        let name = crate::media::leaf(name).unwrap_or("Attachment");
        let name = typed_name(name, &mime);
        let preview = if image || mime.starts_with("image/") {
            let vector = mime == "image/svg+xml" || Kind::media(&name) == Some(Kind::Svg);
            Preview::Media(if vector { Kind::Svg } else { Kind::Image })
        } else {
            classify(&name, &mime)
        };
        Self {
            source,
            name: preview_name(name, &mime, preview),
            preview,
            bytes: 0,
            line: None,
            attachment: None,
        }
    }

    pub fn named(source: Source, name: String) -> Self {
        Self {
            source,
            preview: classify(&name, ""),
            bytes: 0,
            line: None,
            attachment: None,
            name,
        }
    }

    pub fn inline(uri: Arc<str>) -> Self {
        let mime = uri
            .strip_prefix("data:")
            .and_then(|s| s.split_once(';'))
            .map_or("", |(mime, _)| mime);
        let name = gpui::ImageFormat::from_mime_type(mime)
            .map(|format| format!("Image.{}", format.extension()))
            .unwrap_or_else(|| typed_name("Image", mime));
        Self {
            source: Source::Inline(uri),
            preview: Preview::Media(Kind::media(&name).unwrap_or(Kind::Image)),
            name,
            bytes: 0,
            line: None,
            attachment: None,
        }
    }

    pub fn image_attachment(&self) -> Option<&Attachment> {
        let Source::File(id) = &self.source else {
            return None;
        };
        let image = self.attachment.as_deref()?;
        if !self.is_image()
            || id != &image.file_id
            || id.trim() != id
            || !crate::media::valid_id(id)
        {
            return None;
        }
        let mime = image
            .mime_type
            .split(';')
            .next()?
            .trim()
            .to_ascii_lowercase();
        let declared = mime.strip_prefix("image/").is_some_and(|subtype| {
            subtype.starts_with(|c: char| c.is_ascii_alphanumeric())
                && subtype
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"!#$&^_.+-".contains(&b))
        });
        let generated =
            image.kind == "image" && matches!(mime.as_str(), "" | "application/octet-stream");
        (declared || generated).then_some(image)
    }

    pub fn download_name(&self) -> &str {
        self.attachment
            .as_ref()
            .and_then(|file| crate::media::leaf(&file.name))
            .unwrap_or(&self.name)
    }

    pub fn target(&self) -> Option<String> {
        match &self.source {
            Source::File(id) => attachment_target(id, &self.name, ""),
            Source::Path { path, .. } => Some(path.clone()),
            Source::Inline(_) | Source::Device(_) => None,
        }
    }

    pub fn request(&self, kind: Kind) -> Result<Request> {
        let url = match self.source {
            Source::Inline(_) | Source::Device(_) => String::new(),
            _ => self.source.url()?,
        };
        Ok(Request {
            url,
            kind,
            name: self.name.clone(),
            size: (self.bytes > 0).then_some(self.bytes),
            text: None,
        })
    }
}

fn preview_name(name: String, mime: &str, preview: Preview) -> String {
    let Preview::Media(kind) = preview else {
        return name;
    };
    if Kind::media(&name) == Some(kind) || kind == Kind::QuickLook {
        return name;
    }
    let typed = typed_name("File", mime);
    let extension = match mime {
        "video/x-msvideo" => "avi",
        "video/mpeg" => "mpeg",
        "video/3gpp" => "3gp",
        "video/ogg" => "ogv",
        "audio/x-wav" => "wav",
        "audio/flac" => "flac",
        _ => typed
            .strip_prefix("File.")
            .or_else(|| mime.split_once('/').map(|(_, subtype)| subtype))
            .unwrap_or_default(),
    };
    if !extension.bytes().all(|byte| byte.is_ascii_alphanumeric()) {
        return name;
    }
    let candidate = format!("{name}.{extension}");
    if Kind::media(&candidate) == Some(kind) {
        candidate
    } else {
        name
    }
}

fn classify(name: &str, mime: &str) -> Preview {
    if mime == "application/pdf" {
        return Preview::Media(Kind::Pdf);
    }
    if mime.starts_with("video/") {
        return Preview::Media(Kind::Video);
    }
    if mime.starts_with("audio/") {
        return Preview::Media(Kind::Audio);
    }
    if let Some(kind) = Kind::media(name) {
        return Preview::Media(kind);
    }
    if is_archive_or_executable(name, mime) {
        return Preview::None;
    }
    if is_text(name, mime) {
        return Preview::Text;
    }
    if let Some(kind) = Kind::binary(name) {
        return Preview::Media(kind);
    }
    Preview::Text
}

fn is_archive_or_executable(name: &str, mime: &str) -> bool {
    let extension = name
        .rsplit_once('.')
        .map_or("", |(_, ext)| ext)
        .to_ascii_lowercase();
    matches!(
        extension.as_str(),
        "zip"
            | "rar"
            | "7z"
            | "tar"
            | "gz"
            | "tgz"
            | "xz"
            | "bz2"
            | "zst"
            | "iso"
            | "dmg"
            | "pkg"
            | "exe"
            | "msi"
            | "dll"
            | "app"
            | "dylib"
            | "so"
            | "db"
            | "sqlite"
            | "sqlite3"
    ) || matches!(
        mime,
        "application/zip"
            | "application/gzip"
            | "application/x-tar"
            | "application/x-7z-compressed"
    )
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
                | "htm"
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
        ext if ext.eq_ignore_ascii_case("patch") => "diff",
        ext if ext.len() <= 16 && ext.bytes().all(|b| b.is_ascii_alphanumeric()) => ext,
        _ => "",
    }
}

impl File {
    pub async fn document(&self, client: &Client) -> Result<gpui::SharedString> {
        ensure!(
            self.bytes <= TEXT_LIMIT as u64,
            "Document too large to preview"
        );
        let bytes = self.source.bytes(client, TEXT_LIMIT as u64).await?;
        Self::document_body(bytes)
    }

    fn document_body(bytes: Vec<u8>) -> Result<gpui::SharedString> {
        ensure!(bytes.len() <= TEXT_LIMIT, "Document too large to preview");
        ensure!(!bytes.contains(&0), "Binary document");
        Ok(String::from_utf8(bytes)?.into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn media_uses_the_original_endpoint_and_honors_type_when_names_lack_a_useful_suffix() {
        for (name, mime, kind) in [
            ("upload", "APPLICATION/PDF; charset=binary", Kind::Pdf),
            ("scan.data", "application/pdf", Kind::Pdf),
            ("clip", "video/quicktime", Kind::Video),
            ("clip.bin", "video/x-msvideo", Kind::Video),
            ("diagram", "image/svg+xml", Kind::Svg),
        ] {
            let attachment = Attachment {
                file_id: "id + 1".into(),
                name: name.into(),
                kind: "file".into(),
                mime_type: mime.into(),
                size_bytes: 123,
            };
            let file = File::attachment(&attachment);
            assert_eq!(file.preview, Preview::Media(kind), "{name}");
            let request = file.request(kind).unwrap();
            assert_eq!(request.kind, kind);
            assert_eq!(Kind::media(&request.name), Some(kind));
            assert_eq!(file.download_name(), name);
            assert_eq!(request.size, Some(123));
            assert_eq!(request.url, "/v1/files/id%20%2B%201");
            let tab = file.target().unwrap();
            assert_eq!(crate::media::attachment_id(&tab).as_deref(), Some("id + 1"));
            assert_eq!(crate::media::attachment_name(&tab), Some(file.name));
        }
    }

    #[test]
    fn inferred_extensions_cannot_add_paths_or_control_characters() {
        for mime in [
            "image/../../other.png",
            "image/dir\\test.png",
            "image/foo\n.png",
        ] {
            let image = preview_name("photo".into(), mime, Preview::Media(Kind::Image));
            assert_eq!(image, "photo");
        }
    }

    #[test]
    fn both_html_suffixes_route_to_the_text_viewer_without_a_mime_type() {
        for name in ["article.html", "article.htm", "article.HTM"] {
            assert!(is_text(name, ""), "{name}");
            let file = File::named(Source::File("test".into()), name.into());
            assert_eq!(file.preview, Preview::Text, "{name}");
        }
    }

    #[test]
    fn source_documents_keep_original_bytes_and_reject_binary_content() {
        let file = File::named(Source::File("test".into()), "notes.rs".into());
        let code = "// 🦐\nfn main() {}\n";
        assert!(file.previewable());
        assert_eq!(File::document_body(code.as_bytes().to_vec()).unwrap(), code);
        assert!(File::document_body(vec![0, 1]).is_err());
        assert!(File::document_body(vec![0xff]).is_err());
        assert!(!File::named(Source::File("zip".into()), "a.zip".into()).previewable());
    }
}
