use super::BrowserPreview;
use crate::pip::Floating;
use gpui::{Context, WeakEntity, Window};
use gpui_component::menu::{PopupMenu, PopupMenuItem};
use gpui_kit_assets::IconName as Icon;

#[derive(Clone)]
struct Menu {
    owner: WeakEntity<BrowserPreview>,
    stream: u64,
    corner: (bool, bool),
    custom_size: bool,
}

impl BrowserPreview {
    pub(super) fn menu(
        &self,
        cx: &Context<Self>,
    ) -> impl Fn(PopupMenu, &mut Window, &mut Context<PopupMenu>) -> PopupMenu + use<> {
        let menu = Menu {
            owner: cx.weak_entity(),
            stream: self.preview.stream,
            corner: self.placement.corner(),
            custom_size: self.placement.custom_size(self.content_size()),
        };
        move |popup, window, cx| {
            let corners = menu.clone();
            let reset = menu.item("Reset Size", Icon::Minimize2, |view, cx| {
                let content = view.content_size();
                view.placement.reset_size(content);
                cx.notify();
            });
            popup
                .item(menu.item("Refresh", Icon::RotateCw, BrowserPreview::reload))
                .separator()
                .submenu_with_icon(
                    Some(Icon::Move.into()),
                    "Move to",
                    window,
                    cx,
                    move |popup, _, _| corners.corners(popup),
                )
                .item(reset.disabled(!menu.custom_size))
                .separator()
                .item(menu.item("Close", Icon::X, BrowserPreview::close))
        }
    }
}

impl Menu {
    fn item(
        &self,
        label: &'static str,
        icon: Icon,
        apply: impl Fn(&mut BrowserPreview, &mut Context<BrowserPreview>) + 'static,
    ) -> PopupMenuItem {
        let owner = self.owner.clone();
        let stream = self.stream;
        PopupMenuItem::new(label)
            .icon(icon)
            .on_click(move |_, _, cx| {
                let _ = owner.update(cx, |view, cx| {
                    if view.is_visible() && view.preview.stream == stream {
                        apply(view, cx);
                    }
                });
            })
    }

    fn corners(&self, mut popup: PopupMenu) -> PopupMenu {
        for (label, icon, left, bottom) in [
            ("Top Left", Icon::ArrowUpLeft, true, false),
            ("Top Right", Icon::ArrowUpRight, false, false),
            ("Bottom Left", Icon::ArrowDownLeft, true, true),
            ("Bottom Right", Icon::ArrowDownRight, false, true),
        ] {
            let item = self.item(label, icon, move |view, cx| {
                view.placement.snap(left, bottom);
                cx.notify();
            });
            popup = popup.item(item.checked((left, bottom) == self.corner));
        }
        popup
    }
}
