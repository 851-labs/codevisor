use super::{
    menu::{Action, FolderAction},
    *,
};
use crate::widgets::*;
use desktop_ui::{Activate, column, muted, row};
use gpui_component::{
    ActiveTheme, Sizable,
    input::{Copy, Escape, Input, MoveDown, Search, SelectAll},
    menu::{ContextMenuExt, PopupMenuItem},
    tooltip::Tooltip,
};
use gpui_kit_assets::IconName as I;

impl Tree {
    fn row(&self, index: usize, focused: bool, scale: f32, cx: &Context<Self>) -> AnyElement {
        let Some(item) = self.model.rows.get(index) else {
            return div().into_any_element();
        };
        let entry = item.entry.clone();
        let multiple = self.model.selection.len() > 1 && self.model.selection.contains(&entry.path);
        let weak = cx.weak_entity();
        let clicked = entry.clone();
        let dropped = entry.clone();
        let tooltip = entry.path.clone();
        let delete_title = self.delete_title();
        let transferring = self.transfers.running();
        self.entry_row(index, focused, scale, cx)
            .when_some(self.workspace_file(&entry), |row, file| {
                let row = row.on_drag(file, drag::preview);
                #[cfg(target_os = "macos")]
                let row = row.external_drag_payload(desktop_media::drag::export);
                row
            })
            .tooltip(move |win, cx| Tooltip::new(tooltip.clone()).build(win, cx))
            .on_activate(cx.listener(move |this, event: &ClickEvent, window, cx| {
                if !event.standard_click() || !this.can_activate(window, cx) {
                    return;
                }
                cx.stop_propagation();
                let Some(ix) = this.model.row_index(&clicked) else {
                    return;
                };
                if matches!(&this.form, Some(Edit::Rename(path)) if path == &clicked.path) {
                    return;
                }
                this.focus.focus(window, cx);
                let modifiers = event.modifiers();
                let toggle = modifiers.secondary(cx);
                this.model.select(ix, modifiers.shift, toggle);
                if !toggle && !modifiers.shift {
                    this.activate(ix, Open::click(event.click_count()), window, cx);
                }
                cx.notify();
            }))
            .drag_over::<ExternalPaths>(|style, _, _, cx| style.bg(cx.theme().accent))
            .on_drop(cx.listener(move |this, files: &ExternalPaths, _, cx| {
                this.hover = None;
                cx.stop_propagation();
                if this.model.row_index(&dropped).is_some() {
                    this.upload(dropped.directory().to_owned(), files.paths().to_vec(), cx);
                } else {
                    this.missing_folder(cx);
                }
            }))
            .context_menu(move |mut menu, _, cx| {
                let popup = cx.entity();
                let _ = weak.update(cx, |tree, cx| tree.hold_menu(&popup, cx));
                for (action, title) in Action::menu(entry.is_directory, multiple, delete_title) {
                    let weak = weak.clone();
                    let entry = entry.clone();
                    if matches!(action, Action::Insert | Action::Download | Action::Delete) {
                        menu = menu.separator();
                    }
                    menu = menu.item(
                        PopupMenuItem::new(title)
                            .disabled(
                                multiple && matches!(action, Action::Rename | Action::Search)
                                    || transferring && action.changes_files()
                                    || entry.is_symbolic_link && matches!(action, Action::Search),
                            )
                            .on_click(move |_, win, cx| {
                                let _ = weak
                                    .update(cx, |this, cx| this.perform(action, &entry, win, cx));
                            }),
                    );
                }
                menu
            })
            .into_any_element()
    }

    fn bar(&self, cx: &Context<Self>) -> Div {
        row()
            .px(px(8.))
            .pb(px(6.))
            .w_full()
            .flex_shrink_0()
            .gap(px(2.))
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .child(Input::new(&self.search).small().cleanable(true)),
            )
            .children(
                [
                    ("new-file", I::FilePlus, "New file", FolderAction::NewFile),
                    (
                        "new-dir",
                        I::FolderPlus,
                        "New folder",
                        FolderAction::NewFolder,
                    ),
                    ("upload", I::Upload, "Upload files", FolderAction::Upload),
                ]
                .map(|(id, glyph, title, action)| {
                    tool(id, glyph, title, cx).when_else(
                        self.model.search_root().is_some()
                            && (!self.transfers.running()
                                || matches!(action, FolderAction::Upload)),
                        |button| {
                            button.on_click(cx.listener(move |this, _, win, cx| {
                                let Some(folder) = this.folder() else { return };
                                this.in_folder(action, folder, win, cx);
                            }))
                        },
                        |button| {
                            button.opacity(0.4).cursor_default().aria_description(
                                if self.transfers.running() {
                                    "Wait for file transfers to finish"
                                } else {
                                    "Folder unavailable"
                                },
                            )
                        },
                    )
                }),
            )
            .child(
                tool("refresh", I::RefreshCw, "Refresh files", cx).on_activate(cx.listener(
                    |this, _, win, cx| {
                        if this.can_activate(win, cx) {
                            this.refresh(cx);
                        }
                    },
                )),
            )
    }

    fn contents(&self, cx: &Context<Self>) -> AnyElement {
        if self.model.root.is_empty() {
            return hint(
                "No Folder",
                "This workspace doesn’t have a folder to browse.",
                I::Folder,
                cx,
            )
            .into_any_element();
        }
        if self.model.rows.is_empty() {
            let (title, text) =
                if self.query_task.is_some() || self.loading.contains_key(&self.model.root) {
                    (
                        if self.model.searching {
                            "Searching files…"
                        } else {
                            "Loading…"
                        },
                        "",
                    )
                } else if self.model.search_root().is_none() {
                    ("Folder Unavailable", "")
                } else if self.model.listing_folder() {
                    ("No Files", "This folder is empty.")
                } else if self.model.searching {
                    ("No Results", "Try a different file name.")
                } else if self.message.is_some() {
                    ("No Files", "")
                } else {
                    ("No Files", "This workspace’s folder is empty.")
                };
            return hint(title, text, I::Folder, cx).into_any_element();
        }
        let rows = uniform_list(
            "tree",
            self.model.rows.len(),
            cx.processor(|this, range: std::ops::Range<usize>, window, cx| {
                this.observation.visible = range.clone();
                let focused = window.is_window_active()
                    && (this.focus.is_focused(window)
                        || matches!(this.form, Some(Edit::Rename(_))));
                range
                    .map(|index| this.row(index, focused, window.scale_factor(), cx))
                    .collect::<Vec<_>>()
            }),
        )
        .track_scroll(&self.scroll)
        .size_full()
        .px(spring::GUTTER);
        div()
            .id("tree-rows")
            .flex_1()
            .min_h_0()
            .w_full()
            .child(rows)
            .on_drag_move::<ExternalPaths>(cx.listener(Self::drag_files))
            .on_file_drop_exit(cx.listener(|this, _, _, _| this.hover = None))
            .on_click(cx.listener(|this, _: &ClickEvent, win, cx| {
                this.focus.focus(win, cx);
                this.model.clear_selection();
                cx.notify();
            }))
            .into_any_element()
    }
}

impl Render for Tree {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if let Some(picker) = &self.picker {
            return self.picker_view(picker, cx);
        }
        column()
            .id("file-tree")
            .size_full()
            .overflow_hidden()
            .track_focus(&self.focus)
            .key_context(crate::keyboard::TREE)
            .capture_action(cx.listener(|this, _: &Escape, win, cx| {
                if !this.search.read(cx).is_composing() && !this.field.read(cx).is_composing() {
                    this.cancel(win, cx);
                }
            }))
            .capture_action(cx.listener(|this, _: &Search, win, cx| {
                this.focus_search(win, cx);
                cx.stop_propagation();
            }))
            .capture_action(cx.listener(|this, _: &Copy, win, cx| {
                if this.focus.is_focused(win) {
                    this.copy_selection(cx);
                    cx.stop_propagation();
                }
            }))
            .capture_action(cx.listener(|this, _: &SelectAll, win, cx| {
                if this.focus.is_focused(win) {
                    this.model.select_all();
                    cx.notify();
                    cx.stop_propagation();
                }
            }))
            .capture_action(cx.listener(|this, _: &MoveDown, win, cx| {
                if !win.modifiers().modified() {
                    this.enter_results(win, cx);
                }
            }))
            .capture_key_down(cx.listener(Self::key))
            .on_drop(cx.listener(|this, files: &ExternalPaths, _, cx| {
                this.hover = None;
                if let Some(directory) = this.model.search_root() {
                    this.upload(directory.to_owned(), files.paths().to_vec(), cx)
                } else {
                    this.missing_folder(cx);
                }
            }))
            .when(self.compact, |s| s.pt(px(6.)))
            .when(
                !self.model.root.is_empty() && (!self.compact || self.show_search),
                |s| s.child(self.bar(cx)),
            )
            .when_some(self.model.search_notice, |s, notice| {
                s.child(
                    muted(notice, cx)
                        .text_size(px(11.))
                        .px(px(10.))
                        .pb(px(6.))
                        .flex_shrink_0(),
                )
            })
            .when_some(
                self.form
                    .as_ref()
                    .filter(|edit| !matches!(edit, Edit::Rename(_))),
                |s, edit| {
                    s.child(
                        row()
                            .w_full()
                            .px(px(8.))
                            .pb(px(6.))
                            .gap(px(4.))
                            .text_size(px(11.))
                            .child(edit.title())
                            .child(
                                div()
                                    .flex_1()
                                    .min_w_0()
                                    .child(Input::new(&self.field).small().disabled(self.busy)),
                            )
                            .child(tool("accept", I::Check, "Confirm", cx).on_click(
                                cx.listener(|this, _, win, cx| this.commit(true, win, cx)),
                            ))
                            .child(tool("cancel", I::X, "Cancel", cx).on_click(cx.listener(
                                |this, _, win, cx| {
                                    this.form = None;
                                    this.focus.focus(win, cx);
                                    cx.notify();
                                },
                            ))),
                    )
                },
            )
            .child(self.contents(cx))
            .when_some(
                self.transfers
                    .status()
                    .or_else(|| self.busy.then(|| "Working…".to_owned())),
                |s, text| s.child(muted(text, cx).p(px(8.)).w_full().truncate().flex_none()),
            )
            .when_some(
                self.message
                    .clone()
                    .or_else(|| self.transfers.error.clone())
                    .or_else(|| self.saved.as_ref().map(|(text, _)| text.clone())),
                |s, msg| {
                    s.child(
                        row()
                            .p(px(8.))
                            .text_size(px(11.))
                            .child(muted(msg, cx).flex_1().min_w_0())
                            .child(tool("dismiss", I::X, "Dismiss", cx).on_click(cx.listener(
                                |this, _, _, cx| {
                                    if this.message.take().is_none() {
                                        this.transfers.error = None;
                                    }
                                    this.saved = None;
                                    cx.notify();
                                },
                            ))),
                    )
                },
            )
            .into_any_element()
    }
}
