use super::{File, leaf};
use crate::pictures::Source;
use anyhow::{Context as _, Result, ensure};
use desktop_core::{Client, download_name};
use desktop_media::preview;
use gpui::{Image, ImageFormat};
use std::sync::Arc;

const IMAGE_LIMIT: u64 = 32 * 1024 * 1024;

pub(super) struct Original {
    source: Source,
    format: ImageFormat,
}

impl Original {
    pub fn from_file(file: &File) -> Option<Self> {
        if !file.is_image() {
            return None;
        }
        let format = match &file.source {
            Source::Path { session, path } => {
                if session.trim().is_empty() || leaf(path)? != file.name || !visible_path(path) {
                    return None;
                }
                file_format(&file.name)?
            }
            Source::Inline(uri) => {
                let (mime, data) = uri.strip_prefix("data:")?.split_once(";base64,")?;
                if data.is_empty() || data.len() as u64 > IMAGE_LIMIT {
                    return None;
                }
                ImageFormat::from_mime_type(mime.split(';').next()?)?
            }
            Source::File(_) | Source::Device(_) => return None,
        };
        Some(Self {
            source: file.source.clone(),
            format,
        })
    }

    pub async fn load(self, client: Client) -> Result<Arc<Image>> {
        let bytes = self.source.bytes(&client, IMAGE_LIMIT).await?;
        tokio::task::spawn_blocking(move || validated(self.format, bytes)).await?
    }
}

fn visible_path(path: &str) -> bool {
    let path = path.replace('\\', "/");
    if path.starts_with("//") {
        return false;
    }
    let absolute = path.starts_with('/');
    let path = match path.as_bytes() {
        [drive, b':', b'/', ..] if drive.is_ascii_alphabetic() => &path[2..],
        _ => path.as_str(),
    };
    let mut parts = path.split('/').filter(|part| !matches!(*part, "" | "."));
    if absolute
        && let Some(root) = parts.clone().next()
        && ["dev", "proc", "sys"]
            .iter()
            .any(|name| root.eq_ignore_ascii_case(name))
    {
        return false;
    }
    parts.all(|part| !part.starts_with('.') && download_name::is_portable_component(part))
}

fn file_format(name: &str) -> Option<ImageFormat> {
    Some(
        match name.rsplit_once('.')?.1.to_ascii_lowercase().as_str() {
            "png" | "apng" => ImageFormat::Png,
            "jpg" | "jpeg" | "jfif" => ImageFormat::Jpeg,
            "gif" => ImageFormat::Gif,
            "webp" => ImageFormat::Webp,
            "bmp" => ImageFormat::Bmp,
            "tiff" | "tif" => ImageFormat::Tiff,
            "ico" => ImageFormat::Ico,
            "pnm" | "ppm" | "pgm" | "pbm" => ImageFormat::Pnm,
            "svg" => ImageFormat::Svg,
            _ => return None,
        },
    )
}

fn validated(format: ImageFormat, bytes: Vec<u8>) -> Result<Arc<Image>> {
    ensure!(
        bytes.len() as u64 <= IMAGE_LIMIT,
        "The image exceeds 32 MB."
    );
    if format == ImageFormat::Svg {
        preview::vector(&bytes, 2048).context("The SVG image is invalid.")?;
    } else {
        ensure!(
            matches_format(format, &bytes),
            "The file contents do not match the image type."
        );
        preview::raster(&bytes).context("The image is invalid or too large to decode.")?;
    }
    Ok(Arc::new(Image::from_bytes(format, bytes)))
}

fn matches_format(format: ImageFormat, bytes: &[u8]) -> bool {
    match format {
        ImageFormat::Png => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        ImageFormat::Jpeg => bytes.starts_with(b"\xff\xd8\xff"),
        ImageFormat::Gif => bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a"),
        ImageFormat::Webp => bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"),
        ImageFormat::Bmp => bytes.starts_with(b"BM"),
        ImageFormat::Ico => bytes.starts_with(b"\0\0\x01\0"),
        ImageFormat::Tiff => bytes.starts_with(b"II*\0") || bytes.starts_with(b"MM\0*"),
        ImageFormat::Pnm => matches!(bytes, [b'P', b'1'..=b'7', b, ..] if b.is_ascii_whitespace()),
        ImageFormat::Svg => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{Engine, engine::general_purpose::STANDARD};
    use tiny_skia::Pixmap;

    fn workspace(path: &str) -> File {
        File::named(
            Source::Path {
                session: "session".into(),
                path: path.into(),
            },
            leaf(path).unwrap().to_owned(),
        )
    }

    #[test]
    fn original_imports_never_read_devices_hidden_files_or_unverified_attachment_ids() {
        for path in [
            ".secret.png",
            "images/.private/chart.png",
            r"images\..\other.png",
            "/dev/fd/1.png",
            "/DEV/fd/1.png",
            "/./proc/self/avatar.png",
            "images/CON.png",
            r"\\host\pictures\photo.jpg",
            "image:stream.png",
            "notes.md",
        ] {
            assert!(Original::from_file(&workspace(path)).is_none(), "{path}");
        }
        let image = Arc::new(Image::empty());
        let local = File::device(preview::DeviceFile::image(image), "picked.png", "image/png");
        let unknown = File::named(Source::File("unknown".into()), "picture.png".into());
        for file in [local, unknown] {
            assert!(file.is_image());
            assert!(Original::from_file(&file).is_none());
        }
    }

    #[test]
    fn machine_images_preserve_the_original_encoding_and_reject_disguised_or_truncated_files() {
        let png = Pixmap::new(3, 2).unwrap().encode_png().unwrap();
        let file = workspace(r"C:\dev\images\my picture.PNG");
        let original = Original::from_file(&file).unwrap();
        let image = validated(original.format, png.clone()).unwrap();
        assert_eq!(image.format, ImageFormat::Png);
        assert_eq!(image.bytes, png);
        let jpeg = Original::from_file(&workspace("./assets/photo.jpeg")).unwrap();
        assert!(validated(jpeg.format, png.clone()).is_err());
        assert!(validated(original.format, png[..12].to_vec()).is_err());
        assert!(validated(original.format, b"private text".to_vec()).is_err());
    }

    #[tokio::test]
    async fn embedded_imports_preserve_bytes_and_reject_wrong_types_and_oversized_dimensions() {
        let client = Client::new("https://example.invalid", None).unwrap();
        let uri = |mime: &str, bytes: &[u8]| {
            let encoded = STANDARD.encode(bytes);
            File::inline(format!("data:{mime};base64,{encoded}").into())
        };
        let png = Pixmap::new(4, 1).unwrap().encode_png().unwrap();
        let file = uri("image/png", &png);
        let image = Original::from_file(&file)
            .unwrap()
            .load(client.clone())
            .await
            .unwrap();
        assert_eq!(image.format, ImageFormat::Png);
        assert_eq!(image.bytes, png);
        let svg = r#"<svg xmlns="http://www.w3.org/2000/svg" width="3" height="2"><rect width="3" height="2"/></svg>"#.as_bytes();
        let vector = uri("image/svg+xml", svg);
        let image = Original::from_file(&vector)
            .unwrap()
            .load(client.clone())
            .await
            .unwrap();
        assert_eq!(image.format, ImageFormat::Svg);
        assert_eq!(image.bytes.as_slice(), svg);
        let wide = Pixmap::new(8193, 1).unwrap().encode_png().unwrap();
        for file in [
            uri("image/png", &wide),
            uri("image/gif", &png),
            uri("image/svg+xml", b"<html/>"),
            File::inline("data:image/png;base64,???".into()),
        ] {
            let original = Original::from_file(&file).unwrap();
            assert!(original.load(client.clone()).await.is_err());
        }
    }
}
