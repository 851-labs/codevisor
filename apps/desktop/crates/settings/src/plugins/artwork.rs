use super::*;
use gpui::{Asset, Image, ImageFormat, ObjectFit, RenderOnce, StyledImage, img};
use std::{hash::Hash, sync::Arc, time::Duration};
use tokio::sync::Semaphore;

const MAX_BYTES: u64 = 512 * 1024;

#[derive(Clone)]
struct Source {
    client: Client,
    path: String,
}

impl Hash for Source {
    fn hash<H: std::hash::Hasher>(&self, state: &mut H) {
        self.client.connection_id().hash(state);
        self.path.hash(state);
    }
}

struct Icon;

impl Asset for Icon {
    type Source = Source;
    type Output = Option<Arc<Image>>;

    fn load(source: Source, _: &mut App) -> impl Future<Output = Self::Output> + Send + 'static {
        let task = desktop_core::spawn(source.fetch());
        async move { task.await.ok()?.ok() }
    }
}

impl Source {
    async fn fetch(self) -> Result<Arc<Image>> {
        static REQUESTS: Semaphore = Semaphore::const_new(4);
        let _permit = REQUESTS.acquire().await?;
        let response = self
            .client
            .request(reqwest::Method::GET, &self.path)?
            .timeout(Duration::from_secs(8))
            .send()
            .await?;
        let response = desktop_core::checked(response).await?;
        let kind = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|mime| mime.to_str().ok())
            .unwrap_or_default();
        let Some(format) = format(kind, response.content_length()) else {
            anyhow::bail!("Unsupported plugin icon")
        };
        let bytes = response.bytes().await?;
        Ok(Arc::new(Image::from_bytes(format, bytes.to_vec())))
    }
}

fn format(mime: &str, len: Option<u64>) -> Option<ImageFormat> {
    if !matches!(len, Some(1..=MAX_BYTES)) {
        return None;
    }
    match mime.split(';').next()?.trim() {
        "image/png" => Some(ImageFormat::Png),
        "image/x-icon" => Some(ImageFormat::Ico),
        _ => None,
    }
}

fn path(id: &str, http: Option<&str>, dark: bool) -> String {
    let mut query = url::form_urlencoded::Serializer::new(String::new());
    if let Some(url) = http.and_then(|value| url::Url::parse(value).ok())
        && matches!(url.scheme(), "http" | "https")
        && let Some(host) = url.host_str()
    {
        query.append_pair("host", host);
    }
    query.append_pair("theme", if dark { "dark" } else { "light" });
    format!("/v1/tool-icons/mcp/{}?{}", segment(id), query.finish())
}

#[derive(IntoElement)]
pub(super) struct Artwork {
    source: Option<Source>,
    letter: String,
    side: f32,
}

impl Artwork {
    pub fn new(ui: &Ui, id: &str, name: &str, url: Option<&str>, side: f32) -> Self {
        Self {
            source: ui.pane.client().cloned().map(|client| Source {
                client,
                path: path(id, url, ui.cx.theme().is_dark()),
            }),
            letter: name
                .chars()
                .next()
                .map(|c| c.to_uppercase().to_string())
                .unwrap_or_default(),
            side,
        }
    }
}

impl RenderOnce for Artwork {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let image = self
            .source
            .as_ref()
            .and_then(|source| window.use_asset::<Icon>(source, cx).flatten());
        let side = px(self.side);
        let letter = self.letter;
        let frame = row()
            .size(side)
            .flex_none()
            .justify_center()
            .rounded(px(self.side / 4.))
            .text_color(cx.theme().muted_foreground)
            .text_size(px(self.side * 0.45))
            .font_weight(gpui::FontWeight::SEMIBOLD);
        if let Some(image) = image {
            frame.child(
                img(image)
                    .size(side)
                    .object_fit(ObjectFit::Contain)
                    .with_fallback(move || div().child(letter.clone()).into_any_element()),
            )
        } else {
            frame.bg(cx.theme().group_box).child(letter)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn artwork_requests_include_only_the_host_and_theme() {
        assert_eq!(
            path(
                "sample.dev/tool",
                Some("https://example.test/private?secret=fake"),
                true
            ),
            "/v1/tool-icons/mcp/sample.dev%2Ftool?host=example.test&theme=dark"
        );
        assert_eq!(
            path("local", None, false),
            "/v1/tool-icons/mcp/local?theme=light"
        );
    }

    #[test]
    fn accepts_only_bounded_server_icon_formats() {
        assert!(matches!(
            format("image/png", Some(128)),
            Some(ImageFormat::Png)
        ));
        assert!(matches!(
            format("image/x-icon", Some(12)),
            Some(ImageFormat::Ico)
        ));
        assert!(format("text/html", Some(128)).is_none());
        for len in [None, Some(0), Some(MAX_BYTES + 1)] {
            assert!(format("image/png", len).is_none());
        }
    }
}
