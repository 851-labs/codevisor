use super::*;
use crate::widgets::*;
use desktop_ui::{column, muted, row};
use gpui_component::{
    ActiveTheme, Sizable,
    input::{Copy, Escape, Input, MoveDown, Search, SelectAll},
    menu::{ContextMenuExt, PopupMenuItem},
    tooltip::Tooltip,
};
use gpui_kit_assets::IconName as I;

#[derive(Clone, Copy)]
enum Action {
    Open,
    Diff,
    Insert,
    CopyFiles,
    Copy,
    Relative,
    Rename,
    Download,
    Delete,
    NewFile,
    NewFolder,
    Upload,
}

impl Action {
    fn menu(directory: bool, delete_title: &'static str) -> Vec<(Self, &'static str)> {
        let mut items = vec![(Self::Open, "Open")];
        if directory {
            items.extend([
                (Self::NewFile, "New File…"),
                (Self::NewFolder, "New Folder…"),
                (Self::Upload, "Upload…"),
            ]);
        } else {
            items.push((Self::Diff, "View Changes"));
        }
        items.extend([
            (Self::Insert, "Insert Path in Chat"),
            (Self::CopyFiles, "Copy"),
            (Self::Copy, "Copy Path"),
            (Self::Relative, "Copy Relative Path"),
            (Self::Download, "Download…"),
            (Self::Rename, "Rename…"),
            (Self::Delete, delete_title),
        ]);
        items
    }
}

impl Tree {
    fn perform(
        &mut self,
        action: Action,
        entry: &Arc<Entry>,
        win: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let path = entry.path.clone();
        let Some(ix) = self.model.row_index(entry) else {
            return;
        };
        if matches!(
            action,
            Action::CopyFiles | Action::Copy | Action::Relative | Action::Download | Action::Delete
        ) {
            self.model.select_context(ix);
            cx.notify();
        }
        match action {
            Action::Open => self.activate(ix, Open::Keep, cx),
            Action::Diff => cx.emit(InspectorEvent::OpenDiff(path)),
            Action::Insert => cx.emit(InspectorEvent::Insert(paths::relative(
                &self.model.root,
                &path,
            ))),
            Action::CopyFiles => self.copy_selection(cx),
            Action::Copy | Action::Relative => {
                let paths = self.model.selected_paths();
                if matches!(action, Action::Relative) {
                    copy(
                        paths
                            .iter()
                            .map(|p| paths::relative(&self.model.root, p))
                            .collect::<Vec<_>>()
                            .join("\n"),
                        cx,
                    )
                } else {
                    copy(paths.join("\n"), cx)
                }
            }
            Action::Rename => self.begin(Edit::Rename(path), win, cx),
            Action::Download => self.download(cx),
            Action::Delete => self.delete(win, cx),
            Action::NewFile => self.begin(Edit::File(path), win, cx),
            Action::NewFolder => self.begin(Edit::Folder(path), win, cx),
            Action::Upload => self.pick(path, cx),
        }
    }

    fn row(&self, index: usize, focused: bool, cx: &Context<Self>) -> AnyElement {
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
        self.entry_row(index, focused, cx)
            .when_some(self.drag_file(&entry), |row, file| {
                let row = row.on_drag(file, drag::preview);
                #[cfg(target_os = "macos")]
                let row = row.external_drag_payload(desktop_media::drag::export);
                row
            })
            .tooltip(move |win, cx| Tooltip::new(tooltip.clone()).build(win, cx))
            .on_click(cx.listener(move |this, event: &ClickEvent, window, cx| {
                if !event.standard_click() {
                    return;
                }
                cx.stop_propagation();
                this.focus.focus(window, cx);
                let modifiers = event.modifiers();
                let toggle = modifiers.secondary(cx);
                let Some(ix) = this.model.row_index(&clicked) else {
                    return;
                };
                this.model.select(ix, modifiers.shift, toggle);
                if !toggle && !modifiers.shift {
                    this.activate(ix, Open::click(event.click_count()), cx);
                }
                cx.notify();
            }))
            .drag_over::<ExternalPaths>(|style, _, _, cx| style.bg(cx.theme().accent))
            .on_drop(cx.listener(move |this, files: &ExternalPaths, _, cx| {
                cx.stop_propagation();
                if this.model.row_index(&dropped).is_some() {
                    this.upload(dropped.directory().to_owned(), files.paths().to_vec(), cx);
                }
            }))
            .context_menu(move |mut menu, _, _| {
                for (action, title) in Action::menu(entry.is_directory, delete_title) {
                    let weak = weak.clone();
                    let entry = entry.clone();
                    if matches!(action, Action::Insert | Action::Download | Action::Delete) {
                        menu = menu.separator();
                    }
                    menu = menu.item(
                        PopupMenuItem::new(title)
                            .disabled(multiple && matches!(action, Action::Rename))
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
            .child(tool("new-file", I::FilePlus, "New file", cx).on_click(
                cx.listener(|this, _, win, cx| this.begin(Edit::File(this.folder()), win, cx)),
            ))
            .child(tool("new-dir", I::FolderPlus, "New folder", cx).on_click(
                cx.listener(|this, _, win, cx| this.begin(Edit::Folder(this.folder()), win, cx)),
            ))
            .child(
                tool("upload", I::Upload, "Upload files", cx)
                    .on_click(cx.listener(|this, _, _, cx| this.pick(this.folder(), cx))),
            )
            .child(
                tool("refresh", I::RefreshCw, "Refresh files", cx)
                    .on_click(cx.listener(|this, _, _, cx| this.refresh(cx))),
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
                    ("Loading…", "")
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
                let focused = window.is_window_active()
                    && (this.focus.is_focused(window)
                        || matches!(this.form, Some(Edit::Rename(_))));
                range
                    .map(|index| this.row(index, focused, cx))
                    .collect::<Vec<_>>()
            }),
        )
        .track_scroll(&self.scroll)
        .size_full()
        .px(px(10.));
        div()
            .id("tree-rows")
            .flex_1()
            .min_h_0()
            .w_full()
            .child(rows)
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
                this.upload(this.model.root.clone(), files.paths().to_vec(), cx)
            }))
            .when(self.compact, |s| s.pt(px(6.)))
            .when(
                !self.model.root.is_empty() && (!self.compact || self.show_search),
                |s| s.child(self.bar(cx)),
            )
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
            .when(self.busy, |s| s.child(muted("Working…", cx).p(px(8.))))
            .when_some(self.message.clone(), |s, msg| {
                s.child(
                    row()
                        .p(px(8.))
                        .text_size(px(11.))
                        .child(muted(msg, cx).flex_1().min_w_0())
                        .child(tool("dismiss", I::X, "Dismiss", cx).on_click(cx.listener(
                            |this, _, _, cx| {
                                this.message = None;
                                cx.notify();
                            },
                        ))),
                )
            })
            .into_any_element()
    }
}
