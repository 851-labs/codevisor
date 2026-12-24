use super::{Markup, links};
use crate::{
    InspectorEvent,
    editor::{Rendered, Source},
    paths,
};
use desktop_media::document::PageLink;
use gpui::{prelude::*, *};
use gpui_component::menu::{PopupMenu, PopupMenuItem};
use gpui_kit_assets::IconName;

pub(super) struct Menu {
    position: Point<Pixels>,
    menu: Entity<PopupMenu>,
}

impl Menu {
    pub(super) fn overlay(&self) -> impl IntoElement + use<> {
        deferred(anchored().position(self.position).child(self.menu.clone()))
    }
}

impl Markup {
    pub(super) fn handle_link(
        &mut self,
        link: PageLink,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(source) = self.source.upgrade() else {
            return;
        };
        let current = source.read(cx);
        if !self.is_current(current, cx) {
            return;
        }
        if current.lightbox.is_some() {
            source.update(cx, |current, cx| current.lightbox_link(link, cx));
            return;
        }
        match link {
            PageLink::Open(href) => self.open(&href, cx),
            PageLink::Menu(href) if self.can_open(&href) => self.present(href, window, cx),
            _ => {}
        }
    }

    fn is_current(&self, source: &Source, cx: &Context<Self>) -> bool {
        source.preview
            && matches!(&source.viewer, Some(Rendered::Markdown(view)) if view.entity_id() == cx.entity_id())
            && source.client.connection_id() == self.client.connection_id()
            && source.current_page(cx)
    }

    fn can_open(&self, href: &str) -> bool {
        if href.starts_with(desktop_media::attachment::ORIGIN) {
            return !self.client.is_runner() && links::route(&self.location, href).is_some();
        }
        links::route(&self.location, href).is_some() || paths::web_url(href)
    }

    fn open(&self, href: &str, cx: &mut Context<Self>) {
        if !self.can_open(href) {
            return;
        }
        let _ = self.source.update(cx, |source, cx| {
            if let Some(route) = links::route(&source.location, href) {
                cx.emit(route);
            } else {
                cx.emit(InspectorEvent::OpenUrl(href.to_owned()));
            }
        });
    }

    fn present(&mut self, href: SharedString, window: &mut Window, cx: &mut Context<Self>) {
        let previous = window.focused(cx);
        let owner = cx.weak_entity();
        let target = href.clone();
        let menu = PopupMenu::build(window, cx, |menu, _, _| {
            menu.when_some(previous, |menu, focus| menu.action_context(focus))
                .item(
                    PopupMenuItem::new("Open Link")
                        .icon(IconName::ExternalLink)
                        .on_click(move |_, window, cx| {
                            let _ = owner.update(cx, |view, cx| {
                                view.handle_link(PageLink::Open(target.clone()), window, cx)
                            });
                        }),
                )
                .item(
                    PopupMenuItem::new("Copy Link Address")
                        .icon(IconName::Link)
                        .on_click(move |_, _, cx| {
                            desktop_media::clipboard::invalidate(cx);
                            cx.write_to_clipboard(ClipboardItem::new_string(href.to_string()));
                        }),
                )
        });
        cx.subscribe(&menu, |this, menu, _: &DismissEvent, cx| {
            if this.menu.as_ref().is_some_and(|open| open.menu == menu) {
                this.menu = None;
                cx.notify();
            }
        })
        .detach();
        menu.focus_handle(cx).focus(window, cx);
        self.menu = Some(Menu {
            position: window.mouse_position(),
            menu,
        });
        cx.notify();
    }
}
