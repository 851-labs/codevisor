use super::*;
use crate::Document;
use desktop_ui::{row, system_icon};
use gpui_component::{
    ActiveTheme,
    input::{Replace, Search},
    menu::{PopupMenu, PopupMenuItem},
    tooltip::Tooltip,
};
use gpui_kit_assets::IconName as I;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Toggle {
    Preview,
    Edit,
    Source,
}

impl Toggle {
    fn label(self) -> (I, &'static str) {
        match self {
            Self::Preview => (I::Eye, "Show Preview"),
            Self::Edit => (I::Pencil, "Show Editor"),
            Self::Source => (I::FileCode, "Show Source"),
        }
    }

    pub fn button(self, source: &Entity<Source>, cx: &App) -> impl IntoElement {
        let (glyph, title) = self.label();
        let symbol = match self {
            Self::Preview => "eye",
            Self::Edit => "pencil",
            Self::Source => "chevron.left.forwardslash.chevron.right",
        };
        let owner = source.downgrade();
        row()
            .id("preview")
            .h(px(32.))
            .w(px(40.))
            .role(Role::Button)
            .aria_label(title)
            .cursor_pointer()
            .justify_center()
            .rounded_full()
            .hover(|s| s.bg(cx.theme().foreground.opacity(0.08)))
            .when(matches!(self, Self::Preview), |row| row.pb(px(2.)))
            .child(system_icon(symbol, glyph, 28).points(18))
            .tooltip(move |win, cx| {
                Tooltip::new(title)
                    .action(&Document::TogglePreview, Some(crate::keyboard::TEXT))
                    .build(win, cx)
            })
            .on_click(move |_, window, cx| {
                let _ = owner.update(cx, |source, cx| {
                    source.dispatch(Document::TogglePreview, window, cx);
                });
            })
    }
}

impl Source {
    pub fn preview_action(&self, cx: &App) -> Option<Toggle> {
        if !self.can_find(cx) || !self.can_preview() {
            None
        } else if !self.preview {
            Some(Toggle::Preview)
        } else if self.editable(cx) {
            Some(Toggle::Edit)
        } else {
            Some(Toggle::Source)
        }
    }

    fn text_menu(&self, menu: PopupMenu, cx: &App) -> PopupMenu {
        let focus = if self.preview {
            self.focus.clone()
        } else {
            self.editor.focus_handle(cx)
        };
        menu.action_context(focus)
            .when(self.buffer(cx).editable(), |menu| {
                menu.menu_with_icon_and_disabled(
                    "Save",
                    I::Save,
                    Box::new(Document::Save),
                    !self.can_dispatch(Document::Save, cx),
                )
            })
            .when_some(self.preview_action(cx), |menu, action| {
                let (glyph, title) = action.label();
                menu.menu_with_icon(title, glyph, Box::new(Document::TogglePreview))
            })
            .menu_with_icon("Find in File…", I::Search, Box::new(Search))
            .when(self.editable(cx), |menu| {
                menu.menu_with_icon("Find and Replace…", I::Replace, Box::new(Replace))
            })
            .menu_with_icon("Go to Line…", I::ListOrdered, Box::new(Document::GoToLine))
    }

    pub fn menu(owner: &Entity<Self>, mut menu: PopupMenu, cx: &App) -> PopupMenu {
        let state = owner.read(cx);
        let item = |title: &'static str,
                    icon: I,
                    run: fn(&mut Source, &mut Window, &mut Context<Source>)| {
            let weak = owner.downgrade();
            PopupMenuItem::new(title)
                .icon(icon)
                .on_click(move |_, window, cx| {
                    let _ = weak.update(cx, |this, cx| run(this, window, cx));
                })
        };

        menu = menu.action_context(state.focus.clone());
        if state.can_find(cx) {
            menu = state
                .text_menu(menu, cx)
                .item(item("Wrap Lines", I::TextWrap, Self::toggle_wrap).checked(state.wrap))
                .item(
                    item("Line Numbers", I::ListOrdered, Self::toggle_numbers)
                        .checked(state.numbers),
                )
                .separator();
        }
        let refresh = if state.location.saved() {
            "Reload Attachment"
        } else {
            "Reload from Machine"
        };
        let menu = menu
            .item(item(refresh, I::RefreshCw, Self::refresh))
            .item(item("Download", I::Download, |this, window, cx| {
                transfer::download_original(
                    this.client.clone(),
                    this.location.url(),
                    this.location.name(),
                    window,
                    cx,
                )
            }))
            .item(item("Save As…", I::Save, |this, _, cx| this.download(cx)))
            .item(item("Copy", I::Copy, |this, _, cx| this.copy_file(cx)));
        #[cfg(target_os = "macos")]
        let menu = menu.item(state.share_item(owner, cx));
        menu
    }

    #[cfg(target_os = "macos")]
    fn share_revision(&self, cx: &App) -> Option<u64> {
        let doc = self.document.read(cx);
        let buffer = &doc.content.buffer;
        (doc.active()
            && doc.location.path == self.location.path
            && !buffer.dirty
            && !matches!(buffer.issue, Some(Issue::Missing | Issue::Conflict(_))))
        .then_some(doc.content.revision)
    }

    #[cfg(target_os = "macos")]
    fn share_item(&self, owner: &Entity<Self>, cx: &App) -> PopupMenuItem {
        let owner = owner.downgrade();
        let url = self.location.url();
        let revision = self.share_revision(cx);
        let connection = self.client.connection_id();
        PopupMenuItem::new("Share…")
            .icon(I::Share)
            .disabled(revision.is_none())
            .on_click(move |_, window, cx| {
                let _ = owner.update(cx, |source, cx| {
                    let url = url.clone();
                    let current = move |this: &Self, window: &Window, cx: &App| {
                        this.focus.is_rendered(window)
                            && this.current_page(cx)
                            && this.client.connection_id() == connection
                            && this.location.url() == url
                            && revision.is_some()
                            && this.share_revision(cx) == revision
                    };
                    if current(source, window, cx) {
                        desktop_media::sharing::remote(
                            source.client.clone(),
                            source.location.url(),
                            source.location.name(),
                            current,
                            window,
                            cx,
                        );
                    }
                });
            })
    }

    fn toggle_wrap(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.wrap = !self.wrap;
        self.editor
            .update(cx, |state, cx| state.set_soft_wrap(self.wrap, window, cx));
        cx.notify();
    }

    fn toggle_numbers(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.numbers = !self.numbers;
        self.editor.update(cx, |state, cx| {
            state.set_line_number(self.numbers, window, cx)
        });
        cx.notify();
    }
}
