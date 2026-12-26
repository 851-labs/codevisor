use super::{entry::file_icon, *};
use desktop_ui::{Activate, choices::Movement, column, icon, muted, row};
use gpui_component::{
    ActiveTheme,
    input::{Escape, Input, Search},
    tooltip::Tooltip,
};
use gpui_kit_assets::IconName as I;
use std::collections::HashSet;

enum Choice {
    Header(String),
    Entry(Arc<Entry>, Section),
}

enum Section {
    Recent,
    Workspace,
}

impl Section {
    fn row_id(&self, entry: &Entry) -> ElementId {
        match self {
            Self::Recent => format!("recent-file-{}", entry.path).into(),
            Self::Workspace => entry.row_id(),
        }
    }
}

#[derive(Default)]
pub(super) struct Picker {
    _keys: Option<Subscription>,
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
            let mut seen = HashSet::new();
            let mut recent = self
                .recent
                .iter()
                .filter(|entry| {
                    !self.retired.contains(&entry.path)
                        && model.available(&entry.path, false)
                        && seen.insert(entry.path.as_str())
                })
                .peekable();
            if recent.peek().is_some() {
                self.choices.push(Choice::Header("Recent".into()));
                self.choices.extend(
                    recent
                        .cloned()
                        .map(|file| Choice::Entry(file, Section::Recent)),
                );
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
                .map(|row| Choice::Entry(row.entry.clone(), Section::Workspace)),
        );
        self.cursor = self
            .choices
            .iter()
            .position(|c| matches!(c, Choice::Entry(..)));
    }

    fn step(&mut self, movement: Movement) -> Option<usize> {
        let count = self.choices.len();
        let mut index = movement.cycle(self.cursor?, count);
        let advance = match movement {
            Movement::First | Movement::Down => Movement::Down,
            Movement::Last | Movement::Up => Movement::Up,
        };
        for _ in 0..count {
            if let Choice::Entry(..) = self.choices.get(index)? {
                self.cursor = Some(index);
                return Some(index);
            }
            index = advance.cycle(index, count);
        }
        None
    }

    fn choose(&mut self, entry: &Arc<Entry>) -> bool {
        let Some(index) = self.choices.iter().position(
            |choice| matches!(choice, Choice::Entry(current, _) if Arc::ptr_eq(current, entry)),
        ) else {
            return false;
        };
        self.cursor = Some(index);
        true
    }

    fn selection(&self, new_tab: bool) -> Option<Selection> {
        let Choice::Entry(entry, _) = self.choices.get(self.cursor?)? else {
            return None;
        };
        Some(if entry.is_directory {
            Selection::Search(entry.path.clone())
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
        tree.picker = Some(Picker {
            _keys: Some(Movement::listen(&tree.search, cx, Self::step_choice)),
            ..Picker::default()
        });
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
        match picker.selection(new_tab) {
            Some(Selection::Current(path)) => cx.emit(FileRoute::Navigate(path)),
            Some(Selection::NewTab(path)) => cx.emit(InspectorEvent::OpenFile(path)),
            Some(Selection::Search(folder)) => self.search_in_folder(&folder, window, cx),
            None => {}
        }
    }

    fn step_choice(
        &mut self,
        movement: Movement,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        if !self.can_activate(window, cx) {
            return false;
        }
        if let Some(index) = self.picker.as_mut().and_then(|p| p.step(movement)) {
            self.scroll.scroll_to_item(index, ScrollStrategy::Nearest);
            cx.notify();
        }
        true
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
        let (entry, section) = match choice {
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
            Choice::Entry(entry, section) => (entry, section),
        };
        let relative = paths::relative(&self.model.root, &entry.path);
        let parent = paths::parent(&relative);
        let active = picker.cursor == Some(index);
        let tip = entry.path.clone();
        let clicked = entry.clone();
        line.id(section.row_id(entry))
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
            .on_activate(cx.listener(move |this, event: &ClickEvent, window, cx| {
                if event.standard_click()
                    && this.can_activate(window, cx)
                    && this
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
        let notice = if let Some(message) = self.message.as_deref().or(self.model.search_notice) {
            Some(message.to_owned())
        } else if self.query_task.is_some() {
            Some("Searching files…".to_owned())
        } else if !self.model.searching && self.loading.contains_key(&self.model.root) {
            Some("Loading files…".to_owned())
        } else if count == 0 {
            Some(
                if self.model.searching && !self.model.listing_folder() {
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
mod tests;
