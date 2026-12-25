use super::{UNAVAILABLE, WebView};
use anyhow::{Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use futures::channel::oneshot;
use std::{sync::Arc, time::Duration};

const SCRIPT: &str = include_str!(concat!(env!("OUT_DIR"), "/model.js"));
const CHUNK: usize = 384 * 1024;
const STATUS: &str = "globalThis.modelPreview.status()";
const INVALID: &str = "Check that the model is valid and its resources are embedded.";
const GRAPHICS: &str = "WebGL is unavailable. Check your graphics settings and try again.";

pub(super) struct Asset {
    format: String,
    data: Arc<Vec<u8>>,
}

impl Asset {
    pub fn new(format: &str, data: Arc<Vec<u8>>) -> Result<Self> {
        ensure!(!SCRIPT.is_empty(), "{UNAVAILABLE}");
        ensure!(
            !format.is_empty()
                && format.len() <= 4
                && format
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
                && (1..=32 * 1024 * 1024).contains(&data.len()),
            "{INVALID}"
        );
        Ok(Self {
            format: format.to_owned(),
            data,
        })
    }

    pub async fn show(self, web: &WebView) -> Result<(), &'static str> {
        if query(web, &format!("{SCRIPT}\n;{STATUS}")).await? != "loading" {
            return Err(UNAVAILABLE);
        }
        for bytes in self.data.chunks(CHUNK) {
            if query(web, &append(bytes)).await? != "accepted" {
                return Err(UNAVAILABLE);
            }
        }
        let command = format!("globalThis.modelPreview.start('{}')", self.format);
        let mut status = query(web, &command).await?;
        let mut delay = Duration::from_millis(30);
        loop {
            match status.as_str() {
                "ready" => return Ok(()),
                "graphics" => return Err(GRAPHICS),
                "invalid" => return Err(INVALID),
                "compression" => return Err("Draco-compressed models are not supported."),
                "opening" => {}
                _ => return Err(UNAVAILABLE),
            }
            tokio::time::sleep(delay).await;
            delay = (delay * 2).min(Duration::from_millis(300));
            status = query(web, STATUS).await?;
        }
    }
}

fn append(bytes: &[u8]) -> String {
    format!(
        "globalThis.modelPreview.append('{}')",
        STANDARD.encode(bytes)
    )
}

fn query(
    web: &WebView,
    script: &str,
) -> impl Future<Output = Result<String, &'static str>> + Send + 'static + use<> {
    let (tx, rx) = oneshot::channel();
    web.preview_query(crate::platform::PreviewQuery::Model(script), tx);
    async move { rx.await.map_err(|_| UNAVAILABLE) }
}

fn marks(png: &[u8]) -> Result<String> {
    ensure!(
        (33..=4 * 1024 * 1024).contains(&png.len())
            && png.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR"),
        "Invalid 3D annotation layer"
    );
    let width = u32::from_be_bytes(png[16..20].try_into()?);
    let height = u32::from_be_bytes(png[20..24].try_into()?);
    ensure!(
        (1..=2048).contains(&width) && (1..=2048).contains(&height),
        "Invalid 3D annotation size"
    );
    Ok(format!(
        "globalThis.modelPreview.showMarks({width},{height},'{}')",
        STANDARD.encode(png)
    ))
}

pub(super) fn show_marks(
    web: &WebView,
    png: &[u8],
) -> impl Future<Output = Result<()>> + Send + 'static {
    let response = marks(png).map(|command| query(web, &command));
    async move {
        ensure!(
            response?.await.as_deref() == Ok("accepted"),
            "{UNAVAILABLE}"
        );
        Ok(())
    }
}

pub(super) fn clear_marks(web: &WebView) {
    drop(query(web, "globalThis.modelPreview.clearMarks()"));
}

pub(super) fn capture(web: &WebView) -> impl Future<Output = Result<Vec<u8>>> + Send + 'static {
    let result = query(web, "globalThis.modelPreview.capture()");
    async move {
        let encoded = result.await.map_err(anyhow::Error::msg)?;
        decode_frame(&encoded)
    }
}

fn decode_frame(encoded: &str) -> Result<Vec<u8>> {
    let Some(base64) = encoded.strip_prefix("data:image/png;base64,") else {
        anyhow::bail!("Missing 3D snapshot")
    };
    ensure!(
        !base64.is_empty() && base64.len() <= 24 * 1024 * 1024,
        "Invalid 3D snapshot size"
    );
    Ok(STANDARD.decode(base64)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn model_contents_are_always_binary_chunks() {
        let mut bytes = b"'); window.open('file:///outside'); //\0\n</script>".to_vec();
        bytes.resize(CHUNK + 5, 0xff);
        let chunks: Vec<_> = bytes.chunks(CHUNK).map(append).collect();
        assert_eq!(chunks.len(), 2);
        let mut decoded = Vec::new();
        for chunk in chunks {
            assert!(chunk.len() < 1024 * 1024);
            let content = chunk
                .strip_prefix("globalThis.modelPreview.append('")
                .unwrap()
                .strip_suffix("')")
                .unwrap();
            decoded.extend(STANDARD.decode(content).unwrap());
        }
        assert_eq!(decoded, bytes);
    }

    #[test]
    fn formats_cannot_supply_script_or_paths() {
        for format in ["", "path/stl", "');'", "d..", "µ", "stepX"] {
            assert!(Asset::new(format, Arc::new(vec![1])).is_err());
        }
    }

    #[test]
    fn marks_only_embed_bounded_png_data_and_its_validated_dimensions() {
        let mut png = Vec::from(*b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR");
        png.extend(2048_u32.to_be_bytes());
        png.extend(15_u32.to_be_bytes());
        png.extend(b"user's 'data'");
        let command = marks(&png).unwrap();
        assert_eq!(
            command,
            format!(
                "globalThis.modelPreview.showMarks(2048,15,'{}')",
                STANDARD.encode(&png)
            )
        );
        assert!(marks(&png[..23]).is_err());
        png[19] = 1;
        assert!(marks(&png).is_err());
        png[19] = 0;
        png[23] = 0;
        assert!(marks(&png).is_err());
        png[23] = 1;
        png[12] = b'X';
        assert!(marks(&png).is_err());
    }

    #[test]
    fn capture_requires_a_nonempty_inline_png_payload() {
        for input in [
            "",
            "https://preview.test/a.png",
            "data:image/svg+xml;base64,YWJj",
            "data:image/png;base64,",
            "data:image/png;base64,not-base64!",
        ] {
            assert!(decode_frame(input).is_err());
        }
        assert_eq!(decode_frame("data:image/png;base64,YWJj").unwrap(), b"abc");
    }
}
