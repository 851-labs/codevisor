use super::{Gallery, InspectorEvent, model::Link};
use crate::widgets::{copy, label};
use desktop_media::tool_icons::{self, ToolIcon};
use desktop_ui::{column, muted, row};
use gpui::{prelude::*, *};
use gpui_component::{
    ActiveTheme,
    menu::{ContextMenuExt, PopupMenu, PopupMenuItem},
    tooltip::Tooltip,
};
use gpui_kit_assets::IconName as I;
use url::Position;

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
        let artwork = ToolIcon::site(&address);
        let icon = tool_icons::view(&self.client, artwork.as_ref(), I::Globe, 12.)
            .with_permits(&self.permits);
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
