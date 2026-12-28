use super::*;
use desktop_ui::{material, system_icon};
use gpui_component::{
    button::{Button, ButtonVariants},
    menu::{DropdownMenu, PopupMenu, PopupMenuItem},
};

impl FilePane {
    pub fn preview_control(&self, cx: &App) -> Option<AnyElement> {
        let Content::File(source) = &self.content else {
            return None;
        };
        let toggle = source.read(cx).preview_action(cx)?;
        Some(toggle.button(source, cx).into_any_element())
    }

    pub fn controls(&self, cx: &Context<Self>) -> Option<AnyElement> {
        if matches!(self.content, Content::Directory(_)) {
            return None;
        }
        let weak = cx.weak_entity();
        let bar = row()
            .id("file-controls")
            .map(desktop_ui::titlebar_control)
            .h(px(38.))
            .flex_none()
            .rounded_full()
            .relative()
            .pl(px(4.5))
            .pr(px(2.5))
            .child(material::toolbar_plate(cx.theme().background, cx))
            .children(self.preview_control(cx));
        Some(
            bar.child(
                Button::new("file-actions")
                    .ghost()
                    .rounded_full()
                    .w(px(36.))
                    .h(px(32.))
                    .when(cfg!(target_os = "macos"), |d| {
                        d.pr(px(0.)).pl(px(2.)).pt(px(2.))
                    })
                    .child(
                        system_icon("ellipsis.circle", I::CircleEllipsis, 21)
                            .points(16.5)
                            .physical_size()
                            .color(cx.theme().foreground),
                    )
                    .tooltip("File Actions")
                    .accessibility_label("File Actions")
                    .dropdown_menu_with_anchor(Anchor::TopRight, move |menu, window, cx| {
                        let Some(owner) = weak.upgrade() else {
                            return menu;
                        };
                        Self::file_menu(&owner, menu, cx)
                            .scrollable(true)
                            .max_h(window.viewport_size().height * 0.85)
                    })
                    .on_open_change(cx.listener(|this, open: &bool, _, cx| {
                        this.menu_open = *open;
                        this.cover(this.obscured, cx);
                    })),
            )
            .into_any_element(),
        )
    }

    fn file_menu(owner: &Entity<Self>, mut menu: PopupMenu, cx: &App) -> PopupMenu {
        let pane = owner.read(cx);
        let item =
            |title: &'static str,
             icon: I,
             action: fn(&mut FilePane, &mut Window, &mut Context<FilePane>)| {
                let weak = owner.downgrade();
                PopupMenuItem::new(title)
                    .icon(icon)
                    .on_click(move |_, window, cx| {
                        let _ = weak.update(cx, |this, cx| action(this, window, cx));
                    })
            };
        if let Content::File(source) = &pane.content {
            menu = Source::menu(source, menu, cx).separator();
            if !pane.location.saved() {
                menu = menu.item(item("View Changes", I::GitCompare, |this, _, cx| {
                    cx.emit(InspectorEvent::OpenDiff(this.location.path.clone()));
                }));
            }
        }
        if let Content::Review(review) = &pane.content {
            menu = menu.action_context(review.focus_handle(cx));
        }
        menu = menu.item(
            item("Open File…", I::FolderOpen, Self::toggle_explorer).checked(pane.show_explorer),
        );
        if !pane.location.saved() {
            menu = menu
                .item(item("Copy Path", I::Copy, |this, _, cx| {
                    copy(this.location.path.clone(), cx)
                }))
                .item(item(
                    "Insert Path in Chat",
                    I::MessageSquarePlus,
                    |this, _, cx| {
                        cx.emit(InspectorEvent::Insert(paths::relative(
                            &this.cwd,
                            &this.location.path,
                        )));
                    },
                ));
        }
        menu
    }
}
