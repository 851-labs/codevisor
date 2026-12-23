use super::*;
use crate::widgets::*;
use desktop_ui::{column, icon, muted, row};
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
    fn menu(directory: bool) -> Vec<(Self, &'static str)> {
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
            (Self::Delete, "Delete…"),
        ]);
        items
    }
}

impl Tree {
    fn perform(&mut self, action: Action, entry: &Entry, win: &mut Window, cx: &mut Context<Self>) {
        let path = entry.path.clone();
        let Some(ix) = self.model.index(&path) else {
            return;
        };
        match action {
            Action::Open => self.activate(ix, Open::Keep, cx),
            Action::Diff => cx.emit(InspectorEvent::OpenDiff(path)),
            Action::Insert => cx.emit(InspectorEvent::Insert(paths::relative(
                &self.model.root,
                &path,
            ))),
            Action::CopyFiles => {
                if !self.model.selection.contains(&path) {
                    self.model.select(ix, false, false);
                }
                self.copy_selection(cx);
            }
            Action::Copy | Action::Relative => {
                let paths = if self.model.selection.contains(&path) {
                    self.model.selected_paths()
                } else {
                    vec![path.as_str()]
                };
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
            Action::Download => self.download(entry, cx),
            Action::Delete => self.delete(self.model.targets(&path), win, cx),
            Action::NewFile => self.begin(Edit::File(path), win, cx),
            Action::NewFolder => self.begin(Edit::Folder(path), win, cx),
            Action::Upload => self.pick(path, cx),
        }
    }

    fn row(&self, index: usize, focused: bool, cx: &Context<Self>) -> AnyElement {
        let item = &self.model.rows[index];
        let entry = item.entry.clone();
        let open = self.model.open.contains(&entry.path);
        let active = self.model.selection.contains(&entry.path);
        let renaming = matches!(&self.form, Some(Edit::Rename(path)) if path == &entry.path);
        let multiple = active && self.model.selection.len() > 1;
        let selected = |ix: usize| {
            self.model
                .rows
                .get(ix)
                .is_some_and(|r| self.model.selection.contains(&r.entry.path))
        };
        let joins_above = active && index > 0 && selected(index - 1);
        let joins_below = active && selected(index + 1);
        let weak = cx.weak_entity();
        let path = entry.path.clone();
        let target = entry.directory().to_owned();
        let tooltip = entry.path.clone();
        let title = if self.model.searching {
            paths::relative(&self.model.root, &entry.path)
        } else {
            entry.name.clone()
        };
        let arrow = if open {
            I::ChevronDown
        } else {
            I::ChevronRight
        };
        let glyph = if self.loading.contains_key(&path) {
            I::LoaderCircle
        } else {
            file_icon(&entry, open)
        };
        let color = if active && focused {
            cx.theme().primary_foreground
        } else if entry.is_directory {
            cx.theme().link
        } else {
            cx.theme().muted_foreground
        };
        row()
            .id(("entry", index))
            .w_full()
            .h(px(23.))
            .min_w_0()
            .gap(px(5.))
            .when(!joins_above, |s| s.rounded_t(px(6.)))
            .when(!joins_below, |s| s.rounded_b(px(6.)))
            .pl(px(4. + 14. * item.depth as f32))
            .pr(px(6.))
            .text_size(px(12.))
            .cursor_pointer()
            .when(active && focused, |s| {
                s.bg(cx.theme().primary)
                    .text_color(cx.theme().primary_foreground)
            })
            .when(active && !focused, |s| {
                s.bg(cx.theme().foreground.opacity(0.12))
            })
            .when(joins_below, |s| {
                s.child(
                    div()
                        .absolute()
                        .bottom_0()
                        .left(px(8.))
                        .right(px(8.))
                        .h(px(1.))
                        .bg(color.opacity(0.18)),
                )
            })
            .when(!active, |s| {
                s.hover(|s| s.bg(cx.theme().foreground.opacity(0.05)))
            })
            .child(
                div()
                    .w(px(10.))
                    .flex_shrink_0()
                    .text_color(color)
                    .when(entry.is_directory, |s| s.child(icon(arrow, 10.))),
            )
            .child(
                div()
                    .flex_shrink_0()
                    .text_color(color)
                    .child(icon(glyph, 15.)),
            )
            .when_else(
                renaming,
                |s| {
                    s.child(
                        div()
                            .id("rename")
                            .flex_1()
                            .min_w_0()
                            .text_color(cx.theme().foreground)
                            .on_click(|_, _, cx| cx.stop_propagation())
                            .child(Input::new(&self.field).xsmall().text_size(px(12.))),
                    )
                },
                |s| s.child(label(title)),
            )
            .when(entry.is_symbolic_link, |s| s.child(icon(I::Link, 10.)))
            .tooltip(move |win, cx| Tooltip::new(tooltip.clone()).build(win, cx))
            .on_click(cx.listener(move |this, event: &ClickEvent, window, cx| {
                if !event.standard_click() {
                    return;
                }
                cx.stop_propagation();
                this.focus.focus(window, cx);
                let modifiers = event.modifiers();
                let toggle = modifiers.secondary(cx);
                let Some(ix) = this.model.index(&path) else {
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
                this.upload(target.clone(), files.paths().to_vec(), cx);
            }))
            .context_menu(move |mut menu, _, _| {
                for (action, title) in Action::menu(entry.is_directory) {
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
            .when(!self.model.root.is_empty(), |s| s.child(self.bar(cx)))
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

pub(super) fn file_icon(entry: &Entry, open: bool) -> I {
    if entry.is_directory {
        return if open { I::FolderOpen } else { I::Folder };
    }
    match paths::extension(&entry.name).as_str() {
        "md" | "txt" | "pdf" | "markdown" => I::FileText,
        "jpg" | "jpeg" | "png" | "svg" | "gif" | "webp" => I::FileImage,
        "json" | "yaml" | "toml" | "yml" => I::Braces,
        "mp4" | "mov" | "m4v" => I::Video,
        "rs" | "swift" | "cpp" | "c" | "py" | "js" | "ts" | "jsx" | "tsx" | "css" | "html" => {
            I::FileCode
        }
        _ => I::File,
    }
}
