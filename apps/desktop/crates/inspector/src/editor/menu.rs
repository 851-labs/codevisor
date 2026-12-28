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

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Toggle {
    Preview,
    Edit,
    Source,
}

struct TextActions {
    show_save: bool,
    toggle: Option<Toggle>,
    replace: bool,
}

#[derive(Debug, PartialEq, Eq)]
enum MenuEntry {
    Download,
    SaveAs,
    Copy,
    #[cfg(target_os = "macos")]
    Share,
    Save,
    Show(Toggle),
    Reload(&'static str),
    Find,
    FindAndReplace,
    GoToLine,
    WrapLines,
    LineNumbers,
    Separator,
}

fn menu_entries(location: &Location, text: Option<TextActions>) -> Vec<MenuEntry> {
    use MenuEntry::*;

    let mut entries = vec![
        Download,
        SaveAs,
        Copy,
        #[cfg(target_os = "macos")]
        Share,
        Separator,
    ];
    let reload = if location.saved() {
        Reload("Reload Attachment")
    } else {
        Reload("Reload from Machine")
    };
    let Some(text) = text else {
        entries.push(reload);
        return entries;
    };

    if text.show_save {
        entries.push(Save);
    }
    if let Some(toggle) = text.toggle {
        entries.push(Show(toggle));
    }
    entries.push(reload);

    entries.extend([Separator, Find]);
    if text.replace {
        entries.push(FindAndReplace);
    }
    entries.extend([GoToLine, Separator, WrapLines, LineNumbers]);
    entries
}

impl Toggle {
    fn label(self) -> (I, &'static str) {
        match self {
            Self::Preview => (I::Eye, "Show Preview"),
            Self::Edit => (I::Pencil, "Show Editor"),
            Self::Source => (I::FileCode, "Show Source"),
        }
    }

    fn button_width(self) -> f32 {
        match self {
            Self::Edit => 32.,
            Self::Preview | Self::Source => 39.,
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
            .w(px(self.button_width()))
            .when(cfg!(target_os = "macos"), |d| d.pr(px(2.)))
            .role(Role::Button)
            .aria_label(title)
            .cursor_pointer()
            .justify_center()
            .rounded_full()
            .hover(|s| s.bg(cx.theme().foreground.opacity(0.08)))
            .child(system_icon(symbol, glyph, 28).points(16.5).physical_size())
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

    pub fn menu(owner: &Entity<Self>, menu: PopupMenu, cx: &App) -> PopupMenu {
        let state = owner.read(cx);
        let text = state.can_find(cx).then(|| TextActions {
            show_save: state.buffer(cx).editable(),
            toggle: state.preview_action(cx),
            replace: state.editable(cx),
        });
        let focus = if text.is_some() && !state.preview {
            state.editor.focus_handle(cx)
        } else {
            state.focus.clone()
        };

        menu_entries(&state.location, text)
            .into_iter()
            .fold(menu.action_context(focus), |menu, entry| {
                state.append_entry(owner, menu, entry, cx)
            })
    }

    fn append_entry(
        &self,
        owner: &Entity<Self>,
        menu: PopupMenu,
        entry: MenuEntry,
        cx: &App,
    ) -> PopupMenu {
        use MenuEntry::*;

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

        match entry {
            Download => menu.item(item("Download", I::Download, Self::download_original)),
            SaveAs => menu.item(item("Save As…", I::Save, |this, _, cx| this.download(cx))),
            Copy => menu.item(item("Copy", I::Copy, |this, _, cx| this.copy_file(cx))),
            #[cfg(target_os = "macos")]
            Share => menu.item(self.share_item(owner, cx)),
            Save => menu.menu_with_icon_and_disabled(
                "Save",
                I::Save,
                Box::new(Document::Save),
                !self.can_dispatch(Document::Save, cx),
            ),
            Show(toggle) => {
                let (glyph, title) = toggle.label();
                menu.menu_with_icon(title, glyph, Box::new(Document::TogglePreview))
            }
            Reload(title) => menu.item(item(title, I::RefreshCw, Self::refresh)),
            Find => menu.menu_with_icon("Find in File…", I::Search, Box::new(Search)),
            FindAndReplace => {
                menu.menu_with_icon("Find and Replace…", I::Replace, Box::new(Replace))
            }
            GoToLine => {
                menu.menu_with_icon("Go to Line…", I::ListOrdered, Box::new(Document::GoToLine))
            }
            WrapLines => {
                menu.item(item("Wrap Lines", I::TextWrap, Self::toggle_wrap).checked(self.wrap))
            }
            LineNumbers => menu.item(
                item("Line Numbers", I::ListOrdered, Self::toggle_numbers).checked(self.numbers),
            ),
            Separator => menu.separator(),
        }
    }

    fn download_original(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        transfer::download_original(
            self.client.clone(),
            self.location.url(),
            self.location.name(),
            window,
            cx,
        );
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
        self.editor.update(cx, |state, cx| {
            reflow::set_wrap(state, self.wrap, window, cx)
        });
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

#[cfg(test)]
mod tests {
    use super::{Location, MenuEntry, MenuEntry::*, TextActions, Toggle, menu_entries};

    #[test]
    fn the_editor_pencil_has_a_narrower_target_than_the_eye_or_source_symbol() {
        assert_eq!(Toggle::Edit.button_width(), 32.);
        assert_eq!(Toggle::Preview.button_width(), 39.);
        assert_eq!(Toggle::Source.button_width(), 39.);
    }

    fn assert_menu(path: &str, text: Option<TextActions>, remaining: &[&[MenuEntry]]) {
        let entries = menu_entries(&Location::new("/work", path), text);
        let mut sections = entries.split(|entry| *entry == Separator);
        let transfers = sections.next().unwrap();
        #[cfg(target_os = "macos")]
        assert_eq!(transfers, [Download, SaveAs, Copy, Share], "{path}");
        #[cfg(not(target_os = "macos"))]
        assert_eq!(transfers, [Download, SaveAs, Copy], "{path}");
        assert_eq!(sections.collect::<Vec<_>>(), remaining, "{path}");
    }

    #[test]
    fn editable_files_keep_save_and_preview_below_the_transfer_section() {
        for (path, toggle) in [
            ("notes.txt", None),
            ("README.md", Some(Toggle::Preview)),
            ("README.md", Some(Toggle::Edit)),
        ] {
            let text = TextActions {
                show_save: true,
                toggle,
                replace: true,
            };
            let mut editor = vec![Save];
            editor.extend(toggle.map(Show));
            editor.push(Reload("Reload from Machine"));
            assert_menu(
                path,
                Some(text),
                &[
                    &editor,
                    &[Find, FindAndReplace, GoToLine],
                    &[WrapLines, LineNumbers],
                ],
            );
        }
    }

    #[test]
    fn save_can_remain_visible_when_replace_is_unavailable() {
        let text = TextActions {
            show_save: true,
            toggle: None,
            replace: false,
        };
        assert_menu(
            "notes.txt",
            Some(text),
            &[
                &[Save, Reload("Reload from Machine")],
                &[Find, GoToLine],
                &[WrapLines, LineNumbers],
            ],
        );
    }

    #[test]
    fn saved_markdown_keeps_source_and_find_without_save_or_replace() {
        let text = TextActions {
            show_save: false,
            toggle: Some(Toggle::Source),
            replace: false,
        };
        assert_menu(
            "https://attachments.codevisor.invalid/id?name=notes.md",
            Some(text),
            &[
                &[Show(Toggle::Source), Reload("Reload Attachment")],
                &[Find, GoToLine],
                &[WrapLines, LineNumbers],
            ],
        );
    }

    #[test]
    fn images_go_straight_from_transfers_to_their_own_reload_action() {
        assert_menu("photo.png", None, &[&[Reload("Reload from Machine")]]);
        assert_menu(
            "https://attachments.codevisor.invalid/id?name=photo.png",
            None,
            &[&[Reload("Reload Attachment")]],
        );
    }
}
