use super::{entry::file_icon, *};
use desktop_ui::{column, icon, muted, row};
use gpui_component::{
    ActiveTheme,
    input::{Escape, Input, MoveDown, MoveUp, Search},
    tooltip::Tooltip,
};
use gpui_kit_assets::IconName as I;
use std::collections::HashSet;

enum Choice {
    Header(String),
    Entry(Arc<Entry>),
}

#[derive(Default)]
pub(super) struct Picker {
    recent: Vec<Arc<Entry>>,
    retired: HashSet<String>,
    choices: Vec<Choice>,
    cursor: Option<usize>,
}

#[derive(Debug, Eq, PartialEq)]
enum Selection {
    Search(String),
    Current(String),
    NewTab(String),
}

impl Picker {
    pub(super) fn retire(&mut self, removed: &scope::Subtrees) {
        self.retired.extend(
            self.recent
                .iter()
                .filter(|entry| removed.contains(&entry.path))
                .map(|entry| entry.path.clone()),
        );
    }

    fn rebuild(&mut self, model: &Model) {
        self.choices.clear();
        self.retired.retain(|path| model.index(path).is_none());
        if !model.searching {
            let mut recent = self
                .recent
                .iter()
                .filter(|entry| {
                    !self.retired.contains(&entry.path) && model.available(&entry.path, false)
                })
                .peekable();
            if recent.peek().is_some() {
                self.choices.push(Choice::Header("Recent".into()));
                self.choices.extend(recent.cloned().map(Choice::Entry));
            }
            if !model.rows.is_empty() {
                let root = paths::name(model.root.trim_end_matches(['/', '\\']));
                self.choices.push(Choice::Header(if root.is_empty() {
                    model.root.clone()
                } else {
                    root.into()
                }));
            }
        }
        self.choices.extend(
            model
                .rows
                .iter()
                .map(|row| Choice::Entry(row.entry.clone())),
        );
        self.cursor = self
            .choices
            .iter()
            .position(|c| matches!(c, Choice::Entry(_)));
    }

    fn step(&mut self, forward: bool) -> Option<usize> {
        let mut index = self.cursor?;
        loop {
            index = index.checked_add_signed(if forward { 1 } else { -1 })?;
            if let Choice::Entry(_) = self.choices.get(index)? {
                self.cursor = Some(index);
                return Some(index);
            }
        }
    }

    fn choose(&mut self, entry: &Arc<Entry>) -> bool {
        let Some(index) = self.choices.iter().position(
            |choice| matches!(choice, Choice::Entry(current) if Arc::ptr_eq(current, entry)),
        ) else {
            return false;
        };
        self.cursor = Some(index);
        true
    }

    fn selection(&self, root: &str, new_tab: bool) -> Option<Selection> {
        let Choice::Entry(entry) = self.choices.get(self.cursor?)? else {
            return None;
        };
        Some(if entry.is_directory {
            Selection::Search(format!("{}/", paths::relative(root, &entry.path)))
        } else if new_tab {
            Selection::NewTab(entry.path.clone())
        } else {
            Selection::Current(entry.path.clone())
        })
    }
}

impl Tree {
    pub fn open_page(
        client: Client,
        root: String,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let mut tree = Self::new(client, root, window, cx);
        tree.picker = Some(Picker::default());
        tree
    }

    pub(crate) fn set_recents(&mut self, recent: &crate::FileRecents, cx: &mut Context<Self>) {
        let Some(picker) = &mut self.picker else {
            return;
        };
        let paths = recent.paths(&self.model.root);
        if picker.recent.iter().map(|file| &file.path).eq(paths.iter()) {
            return;
        }
        picker.retired.retain(|path| paths.contains(path));
        picker.recent = paths
            .iter()
            .map(|path| {
                Arc::new(Entry {
                    path: path.clone(),
                    name: paths::name(path).into(),
                    is_directory: false,
                    is_symbolic_link: false,
                })
            })
            .collect();
        if !self.model.searching {
            self.update_picker();
            cx.notify();
        }
    }

    pub(super) fn update_picker(&mut self) {
        if let Some(picker) = &mut self.picker {
            picker.rebuild(&self.model);
            self.scroll.scroll_to_item(0, ScrollStrategy::Top);
        }
    }

    pub(super) fn confirm(&mut self, new_tab: bool, window: &mut Window, cx: &mut Context<Self>) {
        let Some(picker) = &self.picker else { return };
        match picker.selection(&self.model.root, new_tab) {
            Some(Selection::Current(path)) => cx.emit(FileRoute::Navigate(path)),
            Some(Selection::NewTab(path)) => cx.emit(InspectorEvent::OpenFile(path)),
            Some(Selection::Search(query)) => {
                self.search.update(cx, |input, cx| {
                    input.set_value(query, window, cx);
                    input.focus(window, cx);
                });
                self.search(cx);
            }
            None => {}
        }
    }

    fn step_choice(&mut self, forward: bool, window: &mut Window, cx: &mut Context<Self>) {
        if self.search.read(cx).is_composing() || window.modifiers().modified() {
            return;
        }
        if let Some(index) = self.picker.as_mut().and_then(|p| p.step(forward)) {
            self.scroll.scroll_to_item(index, ScrollStrategy::Nearest);
            cx.notify();
        }
        cx.stop_propagation();
    }

    fn choice(&self, index: usize, cx: &Context<Self>) -> AnyElement {
        let Some(picker) = &self.picker else {
            return div().into_any_element();
        };
        let line = row()
            .h(px(28.))
            .w_full()
            .gap(px(6.))
            .px(px(8.))
            .text_size(px(13.));
        let Some(choice) = picker.choices.get(index) else {
            return div().into_any_element();
        };
        let entry = match choice {
            Choice::Header(title) => {
                return line
                    .child(
                        muted(title.clone(), cx)
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_size(px(11.))
                            .truncate(),
                    )
                    .into_any_element();
            }
            Choice::Entry(entry) => entry,
        };
        let relative = paths::relative(&self.model.root, &entry.path);
        let parent = paths::parent(&relative);
        let active = picker.cursor == Some(index);
        let tip = entry.path.clone();
        let clicked = entry.clone();
        line.id(("open-choice", index))
            .role(Role::Button)
            .aria_label(relative.clone())
            .rounded(px(6.))
            .cursor_pointer()
            .when(active, |s| {
                s.bg(cx.theme().primary)
                    .text_color(cx.theme().primary_foreground)
            })
            .when(!active, |s| s.hover(|s| s.bg(cx.theme().accent)))
            .child(file_icon(entry, 16., cx))
            .child(div().min_w_0().truncate().child(entry.name.clone()))
            .when(!parent.is_empty(), |s| {
                s.child(
                    div()
                        .min_w_0()
                        .truncate()
                        .opacity(0.7)
                        .child(parent.to_owned()),
                )
            })
            .when(entry.is_directory, |s| {
                s.child(div().flex_1()).child(icon(I::ChevronRight, 12.))
            })
            .tooltip(move |win, cx| Tooltip::new(tip.clone()).build(win, cx))
            .on_click(cx.listener(move |this, event: &ClickEvent, window, cx| {
                if this
                    .picker
                    .as_mut()
                    .is_some_and(|picker| picker.choose(&clicked))
                {
                    this.confirm(event.modifiers().secondary(cx), window, cx);
                    cx.notify();
                }
            }))
            .into_any_element()
    }

    pub(super) fn picker_view(&self, picker: &Picker, cx: &Context<Self>) -> AnyElement {
        let count = picker.choices.len();
        let mut content = column()
            .id("open-file-picker")
            .w_full()
            .max_w(px(560.))
            .max_h_full()
            .min_h_0()
            .bg(cx.theme().background)
            .border_1()
            .border_color(cx.theme().border)
            .rounded(px(18.))
            .shadow_md()
            .p(px(10.))
            .gap(px(7.))
            .key_context(crate::keyboard::TREE)
            .aria_label("Open File")
            .capture_action(
                cx.listener(|this, _: &MoveDown, win, cx| this.step_choice(true, win, cx)),
            )
            .capture_action(
                cx.listener(|this, _: &MoveUp, win, cx| this.step_choice(false, win, cx)),
            )
            .capture_action(cx.listener(|this, _: &Search, win, cx| {
                this.focus_search(win, cx);
                cx.stop_propagation();
            }))
            .capture_action(cx.listener(|this, _: &Escape, win, cx| {
                if this.model.searching && !this.search.read(cx).is_composing() {
                    this.search
                        .update(cx, |input, cx| input.set_value("", win, cx));
                    this.search(cx);
                    cx.stop_propagation();
                }
            }))
            .child(
                Input::new(&self.search)
                    .cleanable(true)
                    .aria_label("Search workspace files"),
            );
        if count > 0 {
            let list = uniform_list(
                "open-file-list",
                count,
                cx.processor(|this, range: std::ops::Range<usize>, _, cx| {
                    range
                        .map(|index| this.choice(index, cx))
                        .collect::<Vec<_>>()
                }),
            )
            .track_scroll(&self.scroll)
            .size_full();
            content = content.child(
                div()
                    .w_full()
                    .min_h_0()
                    .h(px((count as f32 * 28.).min(398.)))
                    .child(list),
            );
        }
        let notice = if let Some(message) = self.message.as_deref() {
            Some(message.to_owned())
        } else if self.query_task.is_some() {
            Some("Searching files…".to_owned())
        } else if !self.model.searching && self.loading.contains_key(&self.model.root) {
            Some("Loading files…".to_owned())
        } else if count == 0 {
            Some(
                if self.model.searching {
                    "No Matching Files"
                } else {
                    "No Files"
                }
                .to_owned(),
            )
        } else {
            None
        };
        column()
            .size_full()
            .items_center()
            .justify_center()
            .p(px(20.))
            .child(content.when_some(notice, |s, notice| {
                s.child(muted(notice, cx).px(px(8.)).py(px(6.)))
            }))
            .into_any_element()
    }
}

#[cfg(test)]
mod tests {
    use super::{Choice, Entry, Model, Picker, Selection};
    use std::sync::Arc;

    fn entry(name: &str, folder: bool) -> Entry {
        Entry {
            path: format!("/repo/{name}"),
            name: crate::paths::name(name).into(),
            is_directory: folder,
            is_symbolic_link: false,
        }
    }

    #[test]
    fn arrows_skip_headers_and_return_uses_the_requested_destination() {
        let mut model = Model::new("/repo".into());
        model.list(
            "/repo".into(),
            super::Listing {
                path: Some("/repo".into()),
                entries: vec![entry("src", true), entry("main.rs", false)],
                skipped_directories: 0,
                truncated: false,
            },
        );
        let mut picker = Picker {
            recent: vec![
                Arc::new(entry("gone.md", false)),
                Arc::new(entry("src/notes.md", false)),
            ],
            ..Picker::default()
        };
        picker.rebuild(&model);
        assert!(matches!(picker.choices[0], Choice::Header(_)));
        assert_eq!(
            picker.selection(&model.root, false),
            Some(Selection::Current("/repo/src/notes.md".into()))
        );
        assert_eq!(picker.step(true), Some(3));
        assert_eq!(
            picker.selection(&model.root, false),
            Some(Selection::Search("src/".into()))
        );
        assert_eq!(picker.step(true), Some(4));
        assert_eq!(picker.step(true), None);
        assert_eq!(
            picker.selection(&model.root, true),
            Some(Selection::NewTab("/repo/main.rs".into()))
        );
        assert_eq!(picker.step(false), Some(3));
        assert_eq!(picker.step(false), Some(1));
        model.search(Some(vec![entry("matched.rs", false)]));
        picker.rebuild(&model);
        assert_eq!(picker.cursor, Some(0));
        assert_eq!(picker.choices.len(), 1);
        model.search(Some(Vec::new()));
        picker.rebuild(&model);
        assert_eq!(picker.selection(&model.root, false), None);
    }

    #[test]
    fn a_removed_recent_under_an_unlisted_folder_stays_hidden_until_seen_again() {
        let mut model = Model::new("/repo".into());
        let mut picker = Picker {
            recent: vec![
                Arc::new(entry("src/old.md", false)),
                Arc::new(entry("src2/other.md", false)),
            ],
            ..Picker::default()
        };
        picker.retire(&model.invalidate(["/repo/src"]));
        picker.rebuild(&model);
        assert_eq!(
            picker.selection(&model.root, false),
            Some(Selection::Current("/repo/src2/other.md".into()))
        );
        model.search(Some(vec![entry("src/old.md", false)]));
        picker.rebuild(&model);
        model.search(None);
        picker.rebuild(&model);
        assert_eq!(
            picker.selection(&model.root, false),
            Some(Selection::Current("/repo/src/old.md".into()))
        );
    }

    #[test]
    fn an_old_click_cannot_open_the_new_result_at_the_same_position() {
        let mut model = Model::new("/repo".into());
        let mut picker = Picker::default();
        model.search(Some(vec![entry("before", false)]));
        picker.rebuild(&model);
        let before = model.rows[0].entry.clone();
        model.search(Some(vec![entry("after", false)]));
        picker.rebuild(&model);
        assert!(!picker.choose(&before));
        assert!(picker.choose(&model.rows[0].entry));
        assert_eq!(
            picker.selection(&model.root, false),
            Some(Selection::Current("/repo/after".into()))
        );
    }
}
