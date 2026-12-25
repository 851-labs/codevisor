use crate::paths;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Kind {
    Image,
    Svg,
    Pdf,
    Model,
    Audio,
    Video,
    QuickLook,
}

impl Kind {
    pub fn media(name: &str) -> Option<Self> {
        Some(match paths::extension(name).as_str() {
            "svg" => Self::Svg,
            "jpg" | "jpeg" | "png" | "gif" | "webp" | "bmp" | "ico" | "tiff" | "tif" | "avif"
            | "heic" | "heif" | "jfif" | "apng" | "pnm" | "ppm" | "pgm" | "pbm" => Self::Image,
            "pdf" => Self::Pdf,
            "glb" | "gltf" | "obj" | "stl" | "ply" | "fbx" | "usd" | "usda" | "usdc" | "usdz"
            | "3mf" => Self::Model,
            "mp4" | "m4v" | "mov" | "webm" | "mkv" | "avi" | "mpg" | "mpeg" | "3gp" | "ogv" => {
                Self::Video
            }
            "mp3" | "m4a" | "flac" | "wav" | "wave" | "aac" | "ogg" | "oga" | "opus" | "aiff"
            | "aif" | "caf" => Self::Audio,
            _ => return None,
        })
    }

    pub fn binary(name: &str) -> Option<Self> {
        Self::media(name).or_else(|| match paths::extension(name).as_str() {
            "doc" | "docx" | "odt" | "rtf" | "pages" | "ppt" | "pptx" | "key" | "xls" | "xlsx"
            | "numbers" | "ods" | "odp" | "epub" | "psd" | "ttf" | "otf" | "dng" | "icns"
            | "eps" => Some(Self::QuickLook),
            #[cfg(target_os = "macos")]
            extension if valid_extension(extension) && super::platform::has_preview(extension) => {
                Some(Self::QuickLook)
            }
            _ => None,
        })
    }

    pub fn is_picture(self) -> bool {
        matches!(self, Self::Image | Self::Svg)
    }

    pub fn supports_source(self) -> bool {
        matches!(self, Self::Svg | Self::Model)
    }

    pub fn loading(self) -> &'static str {
        match self {
            Self::Audio => "Loading audio…",
            Self::Video => "Loading video…",
            Self::Model => "Loading 3D model…",
            _ => "Loading preview…",
        }
    }

    pub fn unavailable(self) -> &'static str {
        match self {
            Self::Video => "Video unavailable",
            Self::Model => "3D preview unavailable",
            Self::Audio => "Audio unavailable",
            _ => "Preview unavailable",
        }
    }
}

pub(super) fn valid_extension(extension: &str) -> bool {
    !extension.is_empty()
        && extension.len() <= 12
        && extension.bytes().all(|c| c.is_ascii_alphanumeric())
}

pub fn typed_name(name: &str, mime: &str) -> String {
    if !paths::extension(name).is_empty() {
        return name.to_owned();
    }
    let extension = match mime
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase()
        .as_str()
    {
        "image/svg+xml" => "svg",
        "image/jpeg" => "jpg",
        "image/png" => "png",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "image/heic" => "heic",
        "image/avif" => "avif",
        "video/quicktime" => "mov",
        "video/mp4" => "mp4",
        "video/webm" => "webm",
        "video/x-m4v" => "m4v",
        "video/x-matroska" => "mkv",
        "audio/wav" => "wav",
        "audio/mpeg" => "mp3",
        "audio/mp4" => "m4a",
        "audio/ogg" => "ogg",
        "application/pdf" => "pdf",
        "model/gltf+json" => "gltf",
        "model/gltf-binary" => "glb",
        "model/obj" => "obj",
        "model/stl" => "stl",
        "model/3mf" => "3mf",
        "model/vnd.usdz+zip" => "usdz",
        "text/markdown" => "md",
        "text/html" => "html",
        _ => return name.to_owned(),
    };
    format!("{name}.{extension}")
}

#[cfg(test)]
mod tests {
    use super::{Kind, typed_name};

    #[test]
    fn model_extensions_are_direct_interactive_media() {
        for extension in [
            "glb", "gltf", "obj", "stl", "ply", "fbx", "usd", "usdc", "usda", "usdz", "3mf",
        ] {
            let name = format!("Part.{}", extension.to_uppercase());
            assert_eq!(Kind::media(&name), Some(Kind::Model), "{name}");
            assert_eq!(Kind::media(&name), Kind::binary(&name));
        }
        assert_eq!(Kind::media("model.obj.txt"), None);
    }

    #[test]
    fn model_attachments_use_a_known_mime_only_when_there_is_no_extension() {
        for (kind, extension) in [
            ("model/gltf+json", "gltf"),
            ("model/gltf-binary", "glb"),
            ("model/obj", "obj"),
            ("model/stl", "stl"),
            ("model/3mf", "3mf"),
            ("model/vnd.usdz+zip", "usdz"),
        ] {
            assert_eq!(typed_name("part", kind), format!("part.{extension}"));
            assert_eq!(typed_name("part.js", kind), "part.js");
        }
        assert_eq!(typed_name("part", "model/../../gltf"), "part");
    }

    #[test]
    fn original_media_and_quick_look_are_distinct_from_unpreviewable_files() {
        assert_eq!(Kind::media("movie.mov.rs"), None);
        for (name, kind) in [
            ("drawing.SVG", Some(Kind::Svg)),
            ("movie.MOV", Some(Kind::Video)),
            ("recording.m4a", Some(Kind::Audio)),
            ("voice.MP3", Some(Kind::Audio)),
            ("report.PDF", Some(Kind::Pdf)),
            ("report.docx", Some(Kind::QuickLook)),
            ("archive.tar.gz", None),
            ("backup.db", None),
            ("setup.exe", None),
            ("app.dmg", None),
        ] {
            assert_eq!(Kind::binary(name), kind, "{name}");
        }
    }

    #[test]
    fn only_extensionless_attachments_infer_a_type_from_the_mime() {
        let name = typed_name("clip", "Video/quicktime; codecs=h264");
        assert_eq!(name, "clip.mov");
        assert_eq!(Kind::media(&name), Some(Kind::Video));
        assert_eq!(typed_name("movie.txt", "video/mp4"), "movie.txt");
        assert_eq!(
            typed_name("no-extension", "video/../../bad"),
            "no-extension"
        );
    }
}
