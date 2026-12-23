use super::*;
use crate::widgets::tool;
use gpui_component::menu::{PopupMenu, PopupMenuItem};
use gpui_kit_assets::IconName as I;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Toggle {
    Preview,
    Edit,
    Source,
}

impl Toggle {
    pub fn button(self, source: &Entity<Source>, cx: &App) -> impl IntoElement {
        let (glyph, title) = match self {
            Self::Preview => (I::Eye, "Show Preview"),
            Self::Edit => (I::Pencil, "Show Editor"),
            Self::Source => (I::FileCode, "Show Source"),
        };
        let owner = source.downgrade();
        tool("preview", glyph, title, cx)
            .aria_label(title)
            .on_click(move |_, window, cx| {
                let _ = owner.update(cx, |source, cx| source.toggle_preview(window, cx));
            })
    }
}

impl Source {
    pub fn preview_action(&self) -> Option<Toggle> {
        if !self.has_text() || !self.can_preview() || self.reviewing.is_some() {
            None
        } else if !self.preview {
            Some(Toggle::Preview)
        } else if self.buffer.editable() {
            Some(Toggle::Edit)
        } else {
            Some(Toggle::Source)
        }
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

        if state.has_text() && state.reviewing.is_none() {
            if state.buffer.editable() {
                menu = menu.item(
                    item("Save", I::Save, |this, _, cx| this.save(false, cx)).disabled(
                        !state.buffer.dirty || state.buffer.saving || state.buffer.issue.is_some(),
                    ),
                );
            }
            menu = menu
                .item(item("Find…", I::Search, |this, win, cx| {
                    this.find(false, win, cx)
                }))
                .when(state.buffer.editable(), |menu| {
                    menu.item(item("Find and Replace…", I::Replace, |this, win, cx| {
                        this.find(true, win, cx)
                    }))
                })
                .item(item("Go to Line…", I::ListOrdered, Self::prompt_line))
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
        menu.item(item(refresh, I::RefreshCw, Self::refresh))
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
            .item(item("Copy", I::Copy, |this, _, cx| this.copy_file(cx)))
    }

    fn toggle_numbers(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.numbers = !self.numbers;
        self.editor.update(cx, |state, cx| {
            state.set_line_number(self.numbers, window, cx)
        });
        cx.notify();
    }
}
