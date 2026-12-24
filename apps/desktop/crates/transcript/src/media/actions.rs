use super::File;
use crate::TranscriptPane;
use gpui::{
    Context, DismissEvent, Div, Entity, Focusable, Pixels, Point, Stateful, WeakEntity, Window,
    anchored, deferred, prelude::*,
};
use gpui_component::menu::{ContextMenuExt, PopupMenu, PopupMenuItem};
use gpui_kit_assets::IconName as I;

pub(super) struct FileMenu {
    menu: Entity<PopupMenu>,
    position: Point<Pixels>,
}

#[derive(Clone, Copy)]
enum Action {
    AddImage,
    Preview,
    NewTab,
    Download,
    SaveAs,
    Copy,
}

impl TranscriptPane {
    pub(super) fn attachment_actions(
        &self,
        tile: Stateful<Div>,
        row: &str,
        file: File,
        cx: &Context<Self>,
    ) -> impl IntoElement + use<> {
        let menu = self.file_actions(cx);
        let row = row.to_owned();
        let open_row = row.clone();
        let open = file.clone();
        tile.on_click(cx.listener(move |pane, _, window, cx| {
            cx.stop_propagation();
            pane.open_attachment(&open_row, open.clone(), window, cx)
        }))
        .context_menu(move |popup, _, _| menu.build(popup, Some(&row), &file))
    }

    pub(crate) fn file_actions(&self, cx: &Context<Self>) -> FileActions {
        FileActions {
            owner: cx.weak_entity(),
            new_tab: self.host.is_some() || self.bot_thread.is_reader(),
            add_image: !self.bot_archived()
                && self.media.add_image.is_some()
                && self
                    .media
                    .viewer
                    .as_ref()
                    .is_none_or(|viewer| viewer.has_message()),
            save: self.subagent.is_none(),
        }
    }

    fn file_action(
        &mut self,
        action: Action,
        row: Option<&str>,
        file: &File,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        match action {
            Action::AddImage => {
                if !self.bot_archived()
                    && let Some(handler) = self.media.add_image.clone()
                    && let Some(image) = file.image_attachment()
                {
                    self.dismiss_viewer(window, cx);
                    let mut image = image.clone();
                    image.kind = "image".into();
                    window.defer(cx, move |window, cx| handler(image, window, cx));
                }
            }
            Action::Preview => {
                if let Some(row) = row {
                    self.show_viewer(row, file.clone(), window, cx);
                }
            }
            Action::NewTab => {
                if let Some(target) = file.target() {
                    self.open_in_tab(target, file.line, window, cx);
                }
            }
            Action::Download => self.download_file(file, window, cx),
            Action::SaveAs => self.save_file(file, window, cx),
            Action::Copy => self.copy_file(file, cx),
        }
    }

    pub(super) fn show_file_menu(
        &mut self,
        row: &str,
        file: File,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let actions = self.file_actions(cx);
        let focus = window.focused(cx).unwrap_or_else(|| self.focus.clone());
        let menu = PopupMenu::build(window, cx, |menu, _, _| {
            actions.build(menu.action_context(focus), Some(row), &file)
        });
        cx.subscribe(&menu, |this, menu, _: &DismissEvent, cx| {
            if this
                .media
                .menu
                .as_ref()
                .is_some_and(|open| open.menu == menu)
            {
                this.media.menu = None;
                cx.notify();
            }
        })
        .detach();
        menu.focus_handle(cx).focus(window, cx);
        self.media.menu = Some(FileMenu {
            position: window.mouse_position(),
            menu,
        });
        cx.notify();
    }

    pub(crate) fn file_menu_overlay(&self) -> Option<impl IntoElement + use<>> {
        let popup = self.media.menu.as_ref()?;
        Some(
            deferred(
                anchored()
                    .position(popup.position)
                    .child(popup.menu.clone()),
            )
            .with_priority(gpui_base::POPUP_PRIORITY),
        )
    }
}

pub(crate) struct FileActions {
    owner: WeakEntity<TranscriptPane>,
    new_tab: bool,
    add_image: bool,
    save: bool,
}

impl FileActions {
    pub fn build(&self, mut menu: PopupMenu, row: Option<&str>, file: &File) -> PopupMenu {
        let item = |title: &'static str, icon: I, action| {
            let owner = self.owner.clone();
            let file = file.clone();
            let row = row.map(str::to_owned);
            PopupMenuItem::new(title)
                .icon(icon)
                .on_click(move |_, window, cx| {
                    let _ = owner.update(cx, |pane, cx| {
                        pane.file_action(action, row.as_deref(), &file, window, cx);
                    });
                })
        };
        if !menu.is_empty() {
            menu = menu.separator();
        }
        if file.image_attachment().is_some() && self.add_image {
            menu = menu
                .item(item("Add to Chat", I::MessageSquarePlus, Action::AddImage))
                .separator();
        }
        let preview = row.is_some() && file.previewable();
        let new_tab = self.new_tab && file.target().is_some();
        if preview {
            menu = menu.item(item("Preview", I::Eye, Action::Preview));
        }
        if new_tab {
            menu = menu.item(item("Open in New Tab", I::ExternalLink, Action::NewTab));
        }
        if preview || new_tab {
            menu = menu.separator();
        }
        if self.save {
            if row.is_some() {
                menu = menu.item(item("Download", I::Download, Action::Download));
            }
            menu = menu.item(item("Save As…", I::Save, Action::SaveAs));
        }
        menu.item(item("Copy", I::Copy, Action::Copy))
    }
}
