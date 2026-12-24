use super::{Gallery, InspectorEvent, model::Link};
use crate::{
    preview,
    widgets::{copy, label},
};
use desktop_core::{Client, segment};
use desktop_ui::{column, icon, muted, row};
use gpui::{prelude::*, *};
use gpui_component::{
    ActiveTheme,
    menu::{ContextMenuExt, PopupMenu, PopupMenuItem},
    tooltip::Tooltip,
};
use gpui_kit_assets::IconName as I;
use std::{
    hash::{Hash, Hasher},
    sync::Arc,
};
use tokio::sync::Semaphore;
use url::{Position, Url};

impl Gallery {
    pub(super) fn link(&self, link: &Link, cx: &Context<Self>) -> AnyElement {
        let preview = self.previews.get(&link.url);
        let metadata = preview.map(|p| &p.metadata);
        let thumb = preview.and_then(|p| p.image.clone());
        let Some(address) = link.address() else {
            return div().into_any_element();
        };
        let host = &address[Position::BeforeHost..Position::AfterPort];
        let title = metadata
            .and_then(|m| m.title.as_deref())
            .or(link.title.as_deref())
            .unwrap_or(host);
        let site = metadata
            .and_then(|m| m.site_name.as_deref())
            .unwrap_or(host);
        let icon = SiteIcon {
            client: self.client.clone(),
            path: icon_path(&address, cx.theme().is_dark()),
            permits: self.permits.clone(),
        };
        let body = column()
            .flex_1()
            .min_w_0()
            .gap(px(3.))
            .child(
                div()
                    .truncate()
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_size(px(12.))
                    .line_height(px(16.))
                    .child(title.to_owned()),
            )
            .when_some(metadata.and_then(|m| m.description.clone()), |s, text| {
                s.child(
                    muted(text, cx)
                        .text_size(px(11.))
                        .line_height(px(14.))
                        .line_clamp(2),
                )
            })
            .child(
                row()
                    .pt(px(2.))
                    .gap(px(5.))
                    .text_size(px(11.))
                    .line_height(px(14.))
                    .text_color(cx.theme().muted_foreground)
                    .child(icon)
                    .child(label(site.to_owned())),
            );
        let tip = link.url.clone();
        let open = address.to_string();
        let owner = cx.weak_entity();
        let session = link.session_id.clone();
        let link = open.clone();
        row()
            .id(format!("link-{link}"))
            .role(Role::Button)
            .aria_label(format!("{title}, {host}"))
            .focusable()
            .tab_stop(true)
            .w_full()
            .h(px(84.))
            .gap(px(10.))
            .px(px(10.))
            .rounded(px(8.))
            .bg(cx.theme().foreground.opacity(0.034))
            .cursor_pointer()
            .hover(|s| s.bg(cx.theme().foreground.opacity(0.065)))
            .focus_visible(|s| s.border_2().border_color(cx.theme().ring))
            .child(body)
            .when_some(thumb, |s, image| {
                s.child(
                    div()
                        .size(px(56.))
                        .flex_none()
                        .rounded(px(8.))
                        .overflow_hidden()
                        .child(img(image).size_full().object_fit(ObjectFit::Cover)),
                )
            })
            .tooltip(move |win, cx| Tooltip::new(tip.clone()).build(win, cx))
            .on_click(cx.listener(move |gallery, event: &ClickEvent, _, cx| {
                if !event.standard_click() {
                    return;
                }
                cx.stop_propagation();
                if gallery.can_open_in_tab {
                    cx.emit(InspectorEvent::OpenUrl(open.clone()));
                } else {
                    cx.open_url(&open);
                }
            }))
            .context_menu(move |menu, _, _| link_menu(menu, &link, &session, &owner))
            .into_any_element()
    }
}

fn link_menu(menu: PopupMenu, link: &str, session: &str, owner: &WeakEntity<Gallery>) -> PopupMenu {
    let address = link.to_owned();
    let browser = link.to_owned();
    let session = session.to_owned();
    let owner = owner.clone();
    menu.item(
        PopupMenuItem::new("Copy Link")
            .icon(I::Link)
            .on_click(move |_, _, cx| copy(address.clone(), cx)),
    )
    .item(
        PopupMenuItem::new("Open in Default Browser")
            .icon(I::Globe)
            .on_click(move |_, _, cx| cx.open_url(&browser)),
    )
    .separator()
    .item(
        PopupMenuItem::new("Show in Chat")
            .icon(I::MessageSquare)
            .on_click(move |_, _, cx| {
                let _ = owner.update(cx, |_, cx| {
                    cx.emit(InspectorEvent::OpenSession(session.clone()))
                });
            }),
    )
}

fn icon_path(address: &Url, dark: bool) -> String {
    let origin = segment(&address.origin().ascii_serialization());
    let theme = if dark { "dark" } else { "light" };
    format!("/v1/tool-icons/site?origin={origin}&theme={theme}")
}

#[derive(Clone, IntoElement)]
struct SiteIcon {
    client: Client,
    path: String,
    permits: Arc<Semaphore>,
}

impl Hash for SiteIcon {
    fn hash<H: Hasher>(&self, state: &mut H) {
        self.client.connection_id().hash(state);
        self.path.hash(state);
    }
}

struct Artwork;

impl Asset for Artwork {
    type Source = SiteIcon;
    type Output = Option<Arc<Image>>;

    fn load(source: SiteIcon, _: &mut App) -> impl Future<Output = Self::Output> + Send + 'static {
        let task = desktop_core::spawn(source.fetch());
        async move { task.await.ok().flatten() }
    }
}

impl SiteIcon {
    async fn fetch(self) -> Option<Arc<Image>> {
        let _permit = self.permits.acquire().await.ok()?;
        let response = preview::fetch(&self.client, &self.path).await.ok()?;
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
        let bytes = preview::bytes(response, 512 * 1024).await.ok()?;
        Some(Arc::new(Image::from_bytes(format, bytes)))
    }
}

impl RenderOnce for SiteIcon {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let fallback = || icon(I::Globe, 12.).into_any_element();
        match window.use_asset::<Artwork>(&self, cx).flatten() {
            Some(image) => img(image)
                .size(px(12.))
                .object_fit(ObjectFit::Contain)
                .with_fallback(fallback)
                .into_any_element(),
            None => fallback(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::icon_path;
    use url::Url;

    #[test]
    fn site_icon_is_scoped_to_the_origin_and_theme() {
        let url = Url::parse("https://www.example.org:8080/path?q=one#two").unwrap();
        assert_eq!(
            icon_path(&url, true),
            "/v1/tool-icons/site?origin=https%3A%2F%2Fwww.example.org%3A8080&theme=dark"
        );
        assert_eq!(
            icon_path(&url, false),
            "/v1/tool-icons/site?origin=https%3A%2F%2Fwww.example.org%3A8080&theme=light"
        );
    }
}
