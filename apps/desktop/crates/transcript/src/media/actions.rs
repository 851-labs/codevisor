use super::{
    File,
    chat::ImageActions,
    selection::{Origin, Selection},
};
use crate::TranscriptPane;
use gpui::{
    Context, DismissEvent, Div, Entity, Focusable, Pixels, Point, Stateful, WeakEntity, Window,
    anchored, deferred, prelude::*,
};
use gpui_component::menu::{ContextMenuExt, PopupMenu, PopupMenuItem};
use gpui_kit_assets::IconName as I;
use std::rc::Rc;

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
    #[cfg(target_os = "macos")]
    Share,
}

impl TranscriptPane {
    pub(super) fn attachment_actions(
        &self,
        tile: Stateful<Div>,
        row: &str,
        file: File,
        cx: &Context<Self>,
    ) -> impl IntoElement + use<> {
        let menu = self.row_file_actions(row, cx);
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
        self.actions_at(None, cx)
    }

    pub(crate) fn row_file_actions(&self, row: &str, cx: &Context<Self>) -> FileActions {
        self.actions_at(Some(row), cx)
    }

    fn actions_at(&self, row: Option<&str>, cx: &Context<Self>) -> FileActions {
        FileActions {
            owner: cx.weak_entity(),
            origin: Origin::capture(self, row),
            new_tab: self.can_open_document(),
            images: ImageActions::available(self),
            save: self.subagent.is_none(),
        }
    }

    fn file_action(
        &mut self,
        action: Action,
        selection: Rc<Selection>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !selection.current(self, window) {
            self.media.error = Some("This file is no longer selected. Open its menu again.".into());
            cx.notify();
            return;
        }
        let file = &selection.file;
        match action {
            Action::AddImage => self.add_chat_image(selection, window, cx),
            Action::Preview => {
                if let Some(row) = selection.row.as_deref() {
                    self.preview_attachment(row, file.clone(), window, cx);
                }
            }
            Action::NewTab => {
                if self.can_open_document()
                    && let Some(target) = file.target()
                {
                    self.open_in_tab(target, file.line, window, cx);
                }
            }
            Action::Download => self.download_file(file, window, cx),
            Action::SaveAs => self.save_file(file, window, cx),
            Action::Copy => self.copy_file(file, cx),
            #[cfg(target_os = "macos")]
            Action::Share => self.share_file(selection, window, cx),
        }
    }

    pub(super) fn show_file_menu(
        &mut self,
        row: &str,
        file: File,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let actions = self.row_file_actions(row, cx);
        let focus = window.focused(cx).unwrap_or_else(|| self.focus.clone());
        let menu = PopupMenu::build(window, cx, |menu, _, _| {
            actions.build(menu.action_context(focus), Some(row), &file)
        });
        self.present_file_menu(menu, window, cx);
    }

    pub(crate) fn present_file_menu(
        &mut self,
        menu: Entity<PopupMenu>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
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
    origin: Origin,
    new_tab: bool,
    images: ImageActions,
    save: bool,
}

impl FileActions {
    pub fn build(&self, mut menu: PopupMenu, row: Option<&str>, file: &File) -> PopupMenu {
        let selection = Rc::new(self.origin.select(row, file));
        let item = |title: &'static str, icon: I, action| {
            let owner = self.owner.clone();
            let selection = selection.clone();
            PopupMenuItem::new(title)
                .icon(icon)
                .on_click(move |_, window, cx| {
                    let _ = owner.update(cx, |pane, cx| {
                        pane.file_action(action, selection.clone(), window, cx);
                    });
                })
        };
        if !menu.is_empty() {
            menu = menu.separator();
        }
        if self.images.accepts(file) {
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
        let menu = menu.item(item("Copy", I::Copy, Action::Copy));
        #[cfg(target_os = "macos")]
        let menu = menu.when(self.save, |menu| {
            menu.item(item("Share…", I::Share, Action::Share))
        });
        menu
    }
}
