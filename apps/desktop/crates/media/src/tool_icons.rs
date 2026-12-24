#[cfg(test)]
mod tests;
mod view;

use desktop_core::segment;
use std::{borrow::Cow, fmt, io::Cursor, sync::Arc};
use url::Url;

pub use view::{IconView, view};

#[derive(Clone, Hash)]
pub struct ToolIcon {
    resource: Arc<str>,
    themed: bool,
}

impl fmt::Debug for ToolIcon {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ToolIcon").finish_non_exhaustive()
    }
}

impl ToolIcon {
    pub fn site(address: &Url) -> Option<Self> {
        if !matches!(address.scheme(), "http" | "https")
            || address.host().is_none()
            || !address.username().is_empty()
            || address.password().is_some()
        {
            return None;
        }
        let origin = address.origin().ascii_serialization();
        if origin.len() > 1024 {
            return None;
        }
        Some(Self {
            resource: format!("/v1/tool-icons/site?origin={}", segment(&origin)).into(),
            themed: true,
        })
    }

    pub fn mcp(id: &str, host: Option<&str>) -> Option<Self> {
        if !valid(id, 512) || matches!(id, "." | "..") {
            return None;
        }
        let mut path = format!("/v1/tool-icons/mcp/{}", segment(id));
        if let Some(host) = host.filter(|host| valid_host(host)) {
            path.push_str("?host=");
            path.push_str(&segment(&host.to_ascii_lowercase()));
        }
        Some(Self {
            resource: path.into(),
            themed: true,
        })
    }

    pub fn application(id: &str, path: Option<&str>) -> Option<Self> {
        if !valid(id, 4096) {
            return None;
        }
        let location = if windows_executable(id) {
            if path.is_some_and(|path| path != id) {
                return None;
            }
            Some(id)
        } else {
            if !valid_bundle(id) {
                return None;
            }
            path.filter(|p| {
                valid(p, 4096) && p.starts_with('/') && p.ends_with(".app") && components(&p[1..])
            })
        };
        let mut resource = format!("/v1/tool-icons/app?bundleId={}", segment(id));
        if let Some(path) = location {
            resource.push_str("&path=");
            resource.push_str(&segment(path));
        }
        Some(Self {
            resource: resource.into(),
            themed: false,
        })
    }

    fn path(&self, dark: bool) -> Cow<'_, str> {
        if !self.themed {
            return Cow::Borrowed(&self.resource);
        }
        let separator = if self.resource.contains('?') {
            '&'
        } else {
            '?'
        };
        let theme = if dark { "dark" } else { "light" };
        format!("{}{separator}theme={theme}", self.resource).into()
    }
}

fn valid(text: &str, max: usize) -> bool {
    text.len() <= max && !text.trim().is_empty() && !text.contains(char::is_control)
}

fn valid_host(host: &str) -> bool {
    host.len() <= 253
        && host.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || c == b'-')
        })
}

fn valid_bundle(id: &str) -> bool {
    id.len() <= 255
        && id.contains('.')
        && id.split('.').all(|part| {
            !part.is_empty() && part.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
        })
}

fn components(path: &str) -> bool {
    path.split(['\\', '/'])
        .all(|part| !matches!(part, "" | "." | ".."))
}

fn windows_executable(id: &str) -> bool {
    matches!(
        id.as_bytes(),
        [b'a'..=b'z' | b'A'..=b'Z', b':', b'/' | b'\\', ..]
    ) && id.to_ascii_lowercase().ends_with(".exe")
        && !id[3..].contains(':')
        && components(&id[3..])
}

fn image_format(mime: &str, data: &[u8]) -> Option<gpui::ImageFormat> {
    let (decoded, display) = match mime.split(';').next()?.trim() {
        "image/png" => (image::ImageFormat::Png, gpui::ImageFormat::Png),
        "image/x-icon" => (image::ImageFormat::Ico, gpui::ImageFormat::Ico),
        _ => return None,
    };
    let (width, height) = image::ImageReader::with_format(Cursor::new(data), decoded)
        .into_dimensions()
        .ok()?;
    ((1..=512).contains(&width) && (1..=512).contains(&height)).then_some(display)
}
