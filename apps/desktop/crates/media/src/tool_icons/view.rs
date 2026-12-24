use super::{ToolIcon, image_format};
use desktop_core::Client;
use desktop_ui::icon;
use gpui::{App, Asset, Image, ObjectFit, RenderOnce, StyledImage, Window, img, prelude::*, px};
use gpui_component::ActiveTheme;
use gpui_kit_assets::IconName;
use std::{
    hash::{Hash, Hasher},
    sync::Arc,
    time::Duration,
};
use tokio::sync::Semaphore;

const MAX_BYTES: u64 = 512 * 1024;
static REQUESTS: Semaphore = Semaphore::const_new(4);

#[derive(IntoElement)]
pub struct IconView {
    source: Option<Request>,
    fallback: IconName,
    side: f32,
}

pub fn view(
    client: &Client,
    artwork: Option<&ToolIcon>,
    fallback: IconName,
    side: f32,
) -> IconView {
    let source = artwork.filter(|_| !client.is_runner()).map(|icon| Request {
        client: client.clone(),
        icon: icon.clone(),
        dark: false,
        permits: None,
    });
    IconView {
        source,
        fallback,
        side,
    }
}

impl IconView {
    pub fn with_permits(mut self, permits: &Arc<Semaphore>) -> Self {
        if let Some(source) = &mut self.source {
            source.permits = Some(permits.clone());
        }
        self
    }
}

impl RenderOnce for IconView {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let Self {
            source,
            fallback,
            side,
        } = self;
        let fallback = move || icon(fallback, side).into_any_element();
        let image = source.and_then(|mut request| {
            request.dark = request.icon.themed && cx.theme().is_dark();
            window.use_asset::<Artwork>(&request, cx).flatten()
        });
        match image {
            Some(image) => img(image)
                .size(px(side))
                .object_fit(ObjectFit::Contain)
                .with_fallback(fallback)
                .into_any_element(),
            None => fallback(),
        }
    }
}

#[derive(Clone)]
struct Request {
    client: Client,
    icon: ToolIcon,
    dark: bool,
    permits: Option<Arc<Semaphore>>,
}

impl Hash for Request {
    fn hash<H: Hasher>(&self, state: &mut H) {
        self.client.connection_id().hash(state);
        self.icon.hash(state);
        self.dark.hash(state);
    }
}

struct Artwork;
impl Asset for Artwork {
    type Source = Request;
    type Output = Option<Arc<Image>>;

    fn load(source: Request, _: &mut App) -> impl Future<Output = Self::Output> + Send + 'static {
        let task = desktop_core::spawn(source.fetch());
        async move { task.await.ok().flatten() }
    }
}

impl Request {
    async fn fetch(self) -> Option<Arc<Image>> {
        let _local = match &self.permits {
            Some(permits) => Some(permits.acquire().await.ok()?),
            None => None,
        };
        let _permit = REQUESTS.acquire().await.ok()?;
        tokio::time::timeout(Duration::from_secs(8), self.download())
            .await
            .ok()?
    }

    async fn download(&self) -> Option<Arc<Image>> {
        let path = self.icon.path(self.dark);
        let response = crate::preview::fetch(&self.client, &path).await.ok()?;
        let mime = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)?
            .clone();
        let bytes = crate::preview::bytes(response, MAX_BYTES).await.ok()?;
        let format = image_format(mime.to_str().ok()?, &bytes)?;
        Some(Arc::new(Image::from_bytes(format, bytes)))
    }
}
