use super::Automation;
use desktop_core::{Client, segment};
use desktop_ui::icon;
use gpui::{
    AnyElement, App, Asset, Image, ImageFormat, ObjectFit, RenderOnce, StyledImage, Window, img,
    prelude::*, px,
};
use gpui_component::ActiveTheme;
use gpui_kit_assets::IconName;
use std::{
    hash::{Hash, Hasher},
    sync::Arc,
    time::Duration,
};

const MAX_BYTES: u64 = 512 * 1024;
const SIDE: f32 = 16.;

impl Automation {
    pub(super) fn artwork(&self, client: &Client, cx: &App) -> AnyElement {
        if self.schedule() || self.symbol_name.as_deref() == Some("clock") {
            return icon(IconName::Clock, SIDE).into_any_element();
        }
        PluginIcon {
            client: client.clone(),
            plugin: self.plugin.clone(),
            dark: cx.theme().is_dark(),
        }
        .into_any_element()
    }
}

#[derive(Clone, IntoElement)]
struct PluginIcon {
    client: Client,
    plugin: String,
    dark: bool,
}

impl Hash for PluginIcon {
    fn hash<H: Hasher>(&self, state: &mut H) {
        self.client.connection_id().hash(state);
        self.plugin.hash(state);
        self.dark.hash(state);
    }
}

impl PluginIcon {
    async fn fetch(self) -> Option<Arc<Image>> {
        let theme = if self.dark { "dark" } else { "light" };
        let path = format!("/v1/tool-icons/mcp/{}?theme={theme}", segment(&self.plugin));
        let response = self
            .client
            .request(reqwest::Method::GET, &path)
            .ok()?
            .timeout(Duration::from_secs(8))
            .send()
            .await
            .ok()?;
        if !response.status().is_success()
            || !matches!(response.content_length(), Some(1..=MAX_BYTES))
        {
            return None;
        }
        let mime = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)?
            .to_str()
            .ok()?;
        let format = match mime.split(';').next()?.trim() {
            "image/png" => ImageFormat::Png,
            "image/x-icon" => ImageFormat::Ico,
            _ => return None,
        };
        let bytes = response.bytes().await.ok()?;
        Some(Arc::new(Image::from_bytes(format, bytes.to_vec())))
    }
}

struct Artwork;

impl Asset for Artwork {
    type Source = PluginIcon;
    type Output = Option<Arc<Image>>;

    fn load(
        source: PluginIcon,
        _: &mut App,
    ) -> impl Future<Output = Self::Output> + Send + 'static {
        let task = desktop_core::spawn(source.fetch());
        async move { task.await.ok().flatten() }
    }
}

impl RenderOnce for PluginIcon {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let fallback = || icon(IconName::Puzzle, SIDE).into_any_element();
        match window.use_asset::<Artwork>(&self, cx).flatten() {
            Some(image) => img(image)
                .size(px(SIDE))
                .object_fit(ObjectFit::Contain)
                .with_fallback(fallback)
                .into_any_element(),
            None => fallback(),
        }
    }
}
