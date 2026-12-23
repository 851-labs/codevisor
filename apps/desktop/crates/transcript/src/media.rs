use crate::{TranscriptEvent, TranscriptPane, api::Attachment};
use anyhow::{Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use desktop_core::{Client, checked, segment};
use desktop_ui::{column, icon, muted, row};
use gpui::{
    App, Asset, Context, Div, Image, ImageCacheError, ImageFormat, ImageSource, RenderImage,
    StyledImage, div, img, prelude::*, px,
};
use gpui_component::{ActiveTheme, IconName};
use percent_encoding::percent_decode_str;
use std::{
    hash::{Hash, Hasher},
    sync::Arc,
};
use url::Url;

const ATTACHMENTS: &str = "https://attachments.codevisor.invalid/";
const IMAGE_LIMIT: usize = 32 * 1024 * 1024;

#[derive(Default)]
pub(crate) struct Media {
    preview: Option<Attachment>,
    pub error: Option<String>,
}

impl Media {
    pub fn dismiss(&mut self) -> bool {
        self.preview.take().is_some()
    }
}

#[derive(Clone)]
struct Picture {
    client: Client,
    source: Arc<str>,
    preview: bool,
}

impl Hash for Picture {
    fn hash<H: Hasher>(&self, state: &mut H) {
        self.client.base_url().hash(state);
        self.source.hash(state);
        self.preview.hash(state);
    }
}

impl Asset for Picture {
    type Source = Self;
    type Output = Result<Arc<RenderImage>, ImageCacheError>;

    fn load(picture: Self, cx: &mut App) -> impl Future<Output = Self::Output> + Send + 'static {
        let svg = cx.svg_renderer();
        let task = desktop_core::spawn(async move { picture.load_image().await });
        async move {
            let image = task.await.map_err(anyhow::Error::from)??;
            Ok(image.to_image_data(svg)?)
        }
    }
}

impl Picture {
    async fn load_image(&self) -> Result<Image> {
        if let Some(data) = self.source.strip_prefix("data:") {
            let (mime, b64) = data
                .split_once(";base64,")
                .ok_or_else(|| anyhow::anyhow!("Unsupported image"))?;
            ensure!(b64.len() <= IMAGE_LIMIT, "Image too large");
            return decode(mime, STANDARD.decode(b64)?);
        }
        let id =
            attachment_id(&self.source).ok_or_else(|| anyhow::anyhow!("Invalid attachment"))?;
        let path = format!(
            "/v1/files/{}{}",
            segment(&id),
            if self.preview { "?preview=1" } else { "" }
        );
        let mut response = checked(
            self.client
                .request(reqwest::Method::GET, &path)?
                .send()
                .await?,
        )
        .await?;
        let mime = response
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or_default()
            .to_owned();
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await? {
            ensure!(bytes.len() + chunk.len() <= IMAGE_LIMIT, "Image too large");
            bytes.extend_from_slice(&chunk);
        }
        decode(&mime, bytes)
    }
}

fn decode(mime: &str, bytes: Vec<u8>) -> Result<Image> {
    let format = if bytes.starts_with(b"\x89PNG") {
        ImageFormat::Png
    } else if bytes.starts_with(b"\xff\xd8") {
        ImageFormat::Jpeg
    } else if bytes.starts_with(b"GIF8") {
        ImageFormat::Gif
    } else if bytes.starts_with(b"RIFF") {
        ImageFormat::Webp
    } else {
        ImageFormat::from_mime_type(mime.split(';').next().unwrap_or_default())
            .ok_or_else(|| anyhow::anyhow!("Unknown image type"))?
    };
    Ok(Image::from_bytes(format, bytes))
}

fn attachment_id(target: &str) -> Option<String> {
    let raw = target.strip_prefix(ATTACHMENTS)?.split(['?', '#']).next()?;
    let id = percent_decode_str(raw).decode_utf8().ok()?;
    if matches!(id.as_ref(), "" | "." | "..") || id.contains(['/', '\\']) {
        return None;
    }
    Some(id.into_owned())
}

pub(crate) fn source(client: &Client, target: &str, preview: bool) -> ImageSource {
    if !target.starts_with(ATTACHMENTS)
        && (target.starts_with("https://") || target.starts_with("http://"))
    {
        return ImageSource::from(target.to_owned());
    }
    let picture = Picture {
        client: client.clone(),
        source: Arc::from(target),
        preview,
    };
    ImageSource::Custom(Arc::new(move |window, cx| {
        window.use_asset::<Picture>(&picture, cx)
    }))
}

pub(crate) enum Link {
    File(String),
    External(String),
    Attachment(String),
}

pub(crate) fn link(target: &str) -> Option<Link> {
    let target = target.trim();
    if target.starts_with(ATTACHMENTS) {
        return attachment_id(target).map(Link::Attachment);
    }
    if target.is_empty()
        || target.starts_with(['#', '?'])
        || target.starts_with("//")
        || target.contains('\0')
    {
        return None;
    }
    let windows = target.as_bytes().get(1) == Some(&b':')
        && target
            .as_bytes()
            .get(2)
            .is_some_and(|b| matches!(b, b'/' | b'\\'));
    if !windows && let Ok(url) = Url::parse(target) {
        return match url.scheme() {
            "https" | "http" | "mailto" => Some(Link::External(url.into())),
            "file" => url
                .to_file_path()
                .ok()
                .map(|p| Link::File(p.to_string_lossy().into_owned())),
            _ => None,
        };
    }
    let path = target.split('#').next()?;
    let decoded = percent_decode_str(path).decode_utf8().ok()?;
    if decoded.starts_with("//") || decoded.starts_with(r"\\") || decoded.contains('\0') {
        return None;
    }
    Some(Link::File(decoded.into_owned()))
}

impl TranscriptPane {
    pub(crate) fn open_link(&mut self, target: &str, cx: &mut Context<Self>) {
        match link(target) {
            Some(Link::File(path)) => cx.emit(TranscriptEvent::OpenFile(path)),
            Some(Link::External(url)) => cx.open_url(&url),
            Some(Link::Attachment(id)) => {
                if let Some(file) = self
                    .history
                    .turns
                    .iter()
                    .flat_map(|t| &t.item.attachments)
                    .find(|a| a.file_id == id)
                {
                    self.open_attachment(file.clone(), cx);
                } else {
                    let name = Url::parse(target)
                        .ok()
                        .and_then(|url| {
                            url.query_pairs()
                                .find(|(key, _)| key == "name")
                                .map(|(_, v)| v.into_owned())
                        })
                        .unwrap_or_else(|| "attachment".into());
                    self.save_file(id, name, cx);
                }
            }
            None => {}
        }
    }

    fn open_attachment(&mut self, file: Attachment, cx: &mut Context<Self>) {
        if is_image(&file) {
            self.media.preview = Some(file);
            cx.notify();
        } else {
            self.save_file(file.file_id, file.name, cx);
        }
    }

    fn save_file(&mut self, id: String, name: String, cx: &mut Context<Self>) {
        let client = self.client.clone();
        let name = name
            .rsplit(['/', '\\'])
            .next()
            .filter(|s| !matches!(*s, "" | "." | ".."))
            .unwrap_or("attachment");
        let picker = cx.prompt_for_new_path(std::path::Path::new(""), Some(name));
        desktop_ui::run(
            cx,
            async move {
                let Some(path) = picker.await?? else {
                    return Ok(());
                };
                let path_url = format!("/v1/files/{}", segment(&id));
                let mut response = checked(
                    client
                        .request(reqwest::Method::GET, &path_url)?
                        .send()
                        .await?,
                )
                .await?;
                let mut file = tokio::fs::File::create(&path).await?;
                use tokio::io::AsyncWriteExt;
                while let Some(chunk) = response.chunk().await? {
                    file.write_all(&chunk).await?;
                }
                file.flush().await?;
                Ok(())
            },
            |pane, result, _| pane.media.error = result.err().map(|e| e.to_string()),
        )
        .detach();
    }

    pub(crate) fn attachments(
        &self,
        files: &[Attachment],
        user: bool,
        cx: &mut Context<Self>,
    ) -> Div {
        let mut stack = column()
            .min_w_0()
            .max_w_full()
            .gap(px(6.))
            .when(user, |d| d.items_end());
        for file in files {
            let label = file.name.clone();
            let content = if is_image(file) {
                let target = format!("{ATTACHMENTS}{}", segment(&file.file_id));
                img(source(&self.client, &target, true))
                    .max_w_full()
                    .w(px(if user { 180. } else { 340. }))
                    .h(px(if user { 120. } else { 228. }))
                    .rounded(px(10.))
                    .with_fallback(move || div().child(label.clone()).into_any_element())
                    .into_any_element()
            } else {
                row()
                    .gap(px(7.))
                    .p(px(9.))
                    .rounded(px(10.))
                    .bg(cx.theme().muted)
                    .child(icon(IconName::File, 16.))
                    .child(div().truncate().child(label))
                    .child(
                        muted(format!("{} KB", file.size_bytes.div_ceil(1024)), cx)
                            .text_size(px(11.)),
                    )
                    .into_any_element()
            };
            let file = file.clone();
            stack = stack.child(
                div()
                    .id(file.file_id.clone())
                    .max_w_full()
                    .cursor_pointer()
                    .child(content)
                    .on_click(
                        cx.listener(move |pane, _, _, cx| pane.open_attachment(file.clone(), cx)),
                    ),
            );
        }
        stack
    }

    pub(crate) fn preview(&self, cx: &mut Context<Self>) -> Option<impl IntoElement> {
        let file = self.media.preview.clone()?;
        let target = format!("{ATTACHMENTS}{}", segment(&file.file_id));
        Some(
            column()
                .id("attachment-preview")
                .absolute()
                .inset_0()
                .bg(cx.theme().background.opacity(0.97))
                .items_center()
                .p(px(16.))
                .gap(px(10.))
                .occlude()
                .on_click(cx.listener(|pane, _, _, cx| {
                    pane.media.preview = None;
                    cx.notify();
                }))
                .child(
                    img(source(&self.client, &target, false))
                        .w_full()
                        .flex_1()
                        .min_h_0()
                        .with_fallback(|| {
                            div().child("Image preview unavailable").into_any_element()
                        }),
                )
                .child(
                    row()
                        .gap(px(10.))
                        .child(file.name.clone())
                        .child(
                            div()
                                .id("save-file")
                                .text_color(cx.theme().link)
                                .cursor_pointer()
                                .child("Save As…")
                                .on_click(cx.listener(move |pane, _, _, cx| {
                                    cx.stop_propagation();
                                    pane.save_file(file.file_id.clone(), file.name.clone(), cx)
                                })),
                        )
                        .child(icon(IconName::Close, 15.)),
                ),
        )
    }
}

fn is_image(file: &Attachment) -> bool {
    file.kind == "image" || file.mime_type.starts_with("image/")
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn routing_keeps_local_files_attachments_and_web_links_distinct() {
        assert!(
            matches!(link("https://attachments.codevisor.invalid/a%20b?name=hi"),Some(Link::Attachment(id)) if id=="a b")
        );
        assert!(
            matches!(link("https://example.com/file"),Some(Link::External(url)) if url=="https://example.com/file")
        );
        assert!(
            matches!(link("src/a%20file.rs#L21"),Some(Link::File(path)) if path=="src/a file.rs")
        );
        assert!(
            matches!(link(r"C:\repo\file.rs"),Some(Link::File(path)) if path==r"C:\repo\file.rs")
        );
        for invalid in [
            "javascript:alert(1)",
            "%2F%2Fremote",
            "%5C%5Cserver%5Cfile",
            "file%00name",
            "data:text/html,test",
            "#anchor",
            "//other",
            "https://attachments.codevisor.invalid/%2e%2e",
            "https://attachments.codevisor.invalid/a%2Fb",
        ] {
            assert!(link(invalid).is_none(), "{invalid}");
        }
    }
}
