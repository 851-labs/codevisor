use super::{ComputerPreview, layout::Corner};
use gpui::{Context, WeakEntity, Window};
use gpui_component::menu::{PopupMenu, PopupMenuItem};
use gpui_kit_assets::IconName as Icon;

impl ComputerPreview {
    pub(super) fn menu(
        &self,
        cx: &Context<Self>,
    ) -> impl Fn(PopupMenu, &mut Window, &mut Context<PopupMenu>) -> PopupMenu + use<> {
        let menu = Menu {
            owner: cx.weak_entity(),
            corner: self.placement.position.corner,
            custom_size: self.placement.position.area.is_some(),
        };
        move |popup, window, cx| menu.build(popup, window, cx)
    }
}

#[derive(Clone)]
struct Menu {
    owner: WeakEntity<ComputerPreview>,
    corner: Corner,
    custom_size: bool,
}

impl Menu {
    fn item(
        &self,
        title: &'static str,
        glyph: Icon,
        action: impl Fn(&mut ComputerPreview, &mut Context<ComputerPreview>) + 'static,
    ) -> PopupMenuItem {
        let owner = self.owner.clone();
        PopupMenuItem::new(title)
            .icon(glyph)
            .on_click(move |_, _, cx| {
                let _ = owner.update(cx, |view, cx| {
                    if view.ready() {
                        action(view, cx);
                    }
                });
            })
    }

    fn corners(&self, mut menu: PopupMenu) -> PopupMenu {
        for (name, icon, corner) in [
            ("Top Left", Icon::ArrowUpLeft, Corner::TopLeft),
            ("Top Right", Icon::ArrowUpRight, Corner::TopRight),
            ("Bottom Left", Icon::ArrowDownLeft, Corner::BottomLeft),
            ("Bottom Right", Icon::ArrowDownRight, Corner::BottomRight),
        ] {
            menu = menu.item(
                self.item(name, icon, move |view, cx| {
                    let previous = view.placement.position;
                    view.placement.position.corner = corner;
                    view.position_changed(previous, cx);
                })
                .checked(self.corner == corner),
            );
        }
        menu
    }

    fn build(
        &self,
        menu: PopupMenu,
        window: &mut Window,
        cx: &mut Context<PopupMenu>,
    ) -> PopupMenu {
        let corners = self.clone();
        let reset = self.item("Reset Size", Icon::Minimize2, |view, cx| {
            let previous = view.placement.position;
            view.placement.position.area = None;
            view.position_changed(previous, cx);
        });
        menu.item(self.item("Refresh", Icon::RotateCw, ComputerPreview::reload))
            .separator()
            .submenu_with_icon(
                Some(Icon::Move.into()),
                "Move to",
                window,
                cx,
                move |menu, _, _| corners.corners(menu),
            )
            .item(reset.disabled(!self.custom_size))
            .separator()
            .item(self.item("Close", Icon::X, ComputerPreview::dismiss))
    }
}
