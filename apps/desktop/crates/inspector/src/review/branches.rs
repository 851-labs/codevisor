use super::*;
use desktop_ui::choices::{Item, Labels, Pick, Picker, PickerTrigger};
use gpui_component::popover::Popover;
use std::collections::HashSet;

#[cfg(test)]
mod tests;

pub(super) struct Menu {
    picker: Entity<Picker>,
    targets: Vec<String>,
}

struct Choice {
    target: String,
    current: bool,
    remote: bool,
    selected: bool,
}

impl Choice {
    fn rows(refs: &Refs, base: Option<&str>) -> Vec<Self> {
        let mut seen = HashSet::new();
        let duplicates = refs
            .branches
            .iter()
            .filter_map(|branch| (!seen.insert(&branch.name)).then_some(&branch.name))
            .collect::<HashSet<_>>();
        let mut targets = HashSet::new();
        refs.branches
            .iter()
            .filter_map(|branch| {
                let name = &branch.name;
                let prefix = if branch.remote {
                    "refs/remotes/"
                } else {
                    "refs/heads/"
                };
                let qualified = base.and_then(|b| b.strip_prefix(prefix)) == Some(name);
                let target = if duplicates.contains(name) || qualified || name.starts_with('-') {
                    format!("{prefix}{name}")
                } else {
                    name.clone()
                };
                if name.is_empty() || !targets.insert(target.clone()) {
                    return None;
                }
                Some(Self {
                    selected: base == Some(&target),
                    target,
                    current: !branch.remote && refs.current_branch.as_ref() == Some(name),
                    remote: branch.remote,
                })
            })
            .collect()
    }

    fn item(self) -> (String, Item) {
        let location = if self.remote {
            "Remote"
        } else if self.current {
            "Current"
        } else {
            "Local"
        };
        let detail = if self.selected {
            format!("{location} · Base")
        } else {
            location.into()
        };
        let item = Item::new(self.target.clone(), detail);
        (self.target, item)
    }
}

impl Review {
    pub(super) fn choose_branch(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if !self.active() || self.changes.preferences.mode != Scope::Branch {
            return;
        }
        if let Some(menu) = &self.branches {
            menu.picker.read(cx).focus_handle(cx).focus(window, cx);
            return;
        }
        let labels = Labels {
            prompt: "Search branches",
            search: "Search branches",
            empty: "Loading branches…",
        };
        let picker = cx.new(|cx| Picker::new(Vec::new(), labels, window, cx));
        cx.subscribe_in(&picker, window, |this, sender, event, window, cx| {
            let Some(menu) = &this.branches else { return };
            if &menu.picker != sender
                || !this.active()
                || this.changes.preferences.mode != Scope::Branch
            {
                return;
            }
            match event {
                Pick::Cancel => this.branches = None,
                Pick::Selected(index) => {
                    if this.refs_work.is_some() {
                        return;
                    }
                    let Some(name) = menu.targets.get(*index) else {
                        return;
                    };
                    this.change_base(name.clone(), cx);
                }
            }
            this.focus.focus(window, cx);
            cx.notify();
        })
        .detach();
        picker.read(cx).focus_handle(cx).focus(window, cx);
        self.branches = Some(Menu {
            picker,
            targets: Vec::new(),
        });
        self.load_refs(cx);
        cx.notify();
    }

    pub(super) fn receive_branches(&mut self, cx: &mut Context<Self>) {
        let base = self.base_name().map(str::to_owned);
        let Some(menu) = &mut self.branches else {
            return;
        };
        let choices = self
            .refs
            .as_ref()
            .map(|refs| Choice::rows(refs, base.as_deref()));
        let empty = match &choices {
            None => "Couldn’t load branches",
            Some(rows) if rows.is_empty() => "No branches",
            Some(_) => "No matching branches",
        };
        let rows = choices.unwrap_or_default();
        let selected = rows.iter().position(|row| row.selected);
        let (targets, items) = rows.into_iter().map(Choice::item).unzip();
        menu.targets = targets;
        menu.picker.update(cx, |picker, cx| {
            picker.set_items(items, selected, empty, cx)
        });
    }

    fn toggle_branches(&mut self, open: bool, window: &mut Window, cx: &mut Context<Self>) {
        if open {
            self.choose_branch(window, cx);
        } else if self.branches.take().is_some() {
            cx.notify();
        }
    }

    fn retry_branches(&mut self, _: &ClickEvent, window: &mut Window, cx: &mut Context<Self>) {
        let Some(menu) = &self.branches else { return };
        if self.refs_work.is_some() || self.refs.is_some() || !self.active() {
            return;
        }
        menu.picker.update(cx, |picker, cx| {
            picker.set_items(Vec::new(), None, "Loading branches…", cx)
        });
        window.focus(&menu.picker.focus_handle(cx), cx);
        self.load_refs(cx);
    }

    pub(super) fn base_picker(&self, cx: &Context<Self>) -> Popover {
        let name = self.base_name().unwrap_or("Base Branch").to_owned();
        let button = Button::new("base")
            .small()
            .ghost()
            .compact()
            .accessibility_label(format!("Base Branch, {name}"))
            .tooltip(format!("Choose the Branch to Compare With · {name}"))
            .child(div().max_w(px(200.)).truncate().child(name.clone()))
            .dropdown_caret(true);
        let open = self.branches.is_some();
        let trigger = PickerTrigger::new(
            button,
            name,
            false,
            cx.listener(|this, _, window, cx| {
                this.toggle_branches(this.branches.is_none(), window, cx)
            }),
        );
        Popover::new("base-choices")
            .anchor(Anchor::TopLeft)
            .trigger(trigger)
            .open(open)
            .on_open_change(cx.listener(|this, open, window, cx| {
                this.toggle_branches(*open, window, cx);
            }))
            .when_some(self.branches.as_ref(), |popup, menu| {
                let retry = self.refs_work.is_none() && self.refs.is_none();
                let height = menu.targets.len().clamp(2, 10) as f32 * 24. + 46.;
                popup
                    .w(px(340.))
                    .h(px(height + if retry { 32. } else { 0. }))
                    .p_0()
                    .track_focus(&menu.picker.focus_handle(cx))
                    .child(
                        column()
                            .size_full()
                            .child(div().min_h_0().flex_1().child(menu.picker.clone()))
                            .when(retry, |list| {
                                list.child(
                                    Button::new("retry-branches")
                                        .small()
                                        .ghost()
                                        .label("Try Again")
                                        .on_click(cx.listener(Self::retry_branches)),
                                )
                            }),
                    )
            })
    }
}
