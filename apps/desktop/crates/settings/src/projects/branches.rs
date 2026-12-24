use super::*;
use gpui::{RenderOnce, SharedString, WeakEntity};
use gpui_component::{
    IndexPath,
    button::Button,
    combobox::{Combobox, ComboboxEvent, ComboboxState},
    searchable_list::{SearchableListItem, SearchableVec},
    tooltip::Tooltip,
};
use model::Base;
use std::collections::HashSet;
use writes::Change;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Branch {
    #[serde(flatten)]
    base: Base,
    #[serde(default)]
    is_default: bool,
}

#[derive(Clone)]
struct Choice {
    base: Base,
    note: Option<Note>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Note {
    Default,
    Unavailable,
}

impl Choice {
    fn caption(&self) -> Option<&'static str> {
        self.note.map(|note| match note {
            Note::Default => "Default",
            Note::Unavailable => "Unavailable",
        })
    }
}

struct Listing {
    choices: Vec<Choice>,
    status: Option<&'static str>,
}

impl Listing {
    async fn load(checkouts: Vec<Checkout>, current: Base) -> Result<Self> {
        let jobs = checkouts.into_iter().map(|checkout| async move {
            checkout.machine.verify().await?;
            let path = format!("{}/git/branches", checkout.project.path());
            checkout.machine.read(&path).await
        });
        Ok(Self::merge(parallel(jobs.collect()).await?, current))
    }

    fn merge(results: Vec<Result<Vec<Branch>>>, current: Base) -> Self {
        let mut choices = Vec::new();
        let mut seen = HashSet::new();
        let mut failed = false;
        for result in results {
            let Ok(listed) = result else {
                failed = true;
                continue;
            };
            let first = choices.is_empty();
            for branch in listed {
                let base = branch.base;
                if base.remote.trim().is_empty()
                    || base.branch.trim().is_empty()
                    || !seen.insert(base.clone())
                {
                    continue;
                }
                let note = (first && branch.is_default).then_some(Note::Default);
                choices.push(Choice { base, note });
            }
        }
        let status = match (choices.is_empty(), failed) {
            (true, true) => Some("Couldn’t load branches."),
            (true, false) => Some("No remote branches"),
            (false, true) => Some("Some branches couldn’t be loaded."),
            (false, false) => None,
        };
        if !seen.contains(&current) {
            choices.insert(
                0,
                Choice {
                    base: current,
                    note: Some(Note::Unavailable),
                },
            );
        }
        Self { choices, status }
    }
}

impl SearchableListItem for Choice {
    type Value = Base;

    fn value(&self) -> &Base {
        &self.base
    }

    fn title(&self) -> SharedString {
        self.base.name().into()
    }

    fn matches(&self, query: &str) -> bool {
        let name = self.base.name().to_lowercase();
        query
            .split_whitespace()
            .all(|part| name.contains(&part.to_lowercase()))
    }

    fn disabled(&self) -> bool {
        self.note == Some(Note::Unavailable)
    }

    fn render(&self, _: &mut Window, cx: &mut App) -> impl IntoElement {
        row()
            .gap(px(6.))
            .min_w_0()
            .child(div().truncate().child(self.title()))
            .when_some(self.caption(), |row, note| {
                row.child(muted(note, cx).text_size(px(12.)))
            })
    }
}

#[derive(IntoElement)]
pub(super) struct Picker {
    group: Weak<Group>,
    pane: WeakEntity<SettingsPane>,
    busy: bool,
}

impl Picker {
    pub(super) fn new(group: &Arc<Group>, ui: &Ui) -> Self {
        Self {
            group: Arc::downgrade(group),
            pane: ui.cx.weak_entity(),
            busy: ui.busy(),
        }
    }
}

impl RenderOnce for Picker {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let Some(group) = self.group.upgrade() else {
            return div();
        };
        let id = ("project-branches", self.group.as_ptr() as usize);
        let menu = window.use_keyed_state(id, cx, |window, cx| {
            Menu::new(&group, self.pane, window, cx)
        });
        menu.update(cx, |menu, _| menu.busy = self.busy);
        div().min_w_0().w(px(230.)).h(px(28.)).child(
            div()
                .id("project-base-branch")
                .aria_label("Base branch")
                .aria_value(group.current_base().name())
                .tooltip(|window, cx| {
                    Tooltip::new("The branch new worktrees start from").build(window, cx)
                })
                .size_full()
                .child(menu),
        )
    }
}

type Choices = SearchableVec<Choice>;

struct Menu {
    group: Weak<Group>,
    field: Entity<ComboboxState<Choices>>,
    loading: Option<Task<()>>,
    status: Option<&'static str>,
    busy: bool,
}

impl Menu {
    fn new(
        group: &Arc<Group>,
        pane: WeakEntity<SettingsPane>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let current = group.current_base();
        let field = cx.new(|cx| {
            let choices = vec![Choice {
                base: current,
                note: None,
            }];
            ComboboxState::new(Choices::new(choices), vec![IndexPath::new(0)], window, cx)
                .searchable(true)
        });
        cx.subscribe(
            &field,
            move |menu, _, event: &ComboboxEvent<Choices>, cx| {
                if let ComboboxEvent::Change(values) = event
                    && let [base] = values.as_slice()
                    && !menu.busy
                    && let Some(group) = menu.group.upgrade()
                {
                    menu.loading = None;
                    let change = Change::Base(Some(base.clone())).action(&group);
                    let _ = pane.update(cx, |pane, cx| change.invoke(pane, cx));
                }
            },
        )
        .detach();

        let mut menu = Self {
            group: Arc::downgrade(group),
            field,
            loading: None,
            status: None,
            busy: false,
        };
        menu.reload(window, cx);
        menu
    }

    fn reload(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.busy || self.loading.is_some() {
            return;
        }
        let Some(group) = self.group.upgrade() else {
            return;
        };
        let checkouts = group.git().cloned().collect();
        let current = group.current_base();
        self.loading = Some(desktop_ui::run_in(
            window,
            cx,
            Listing::load(checkouts, current),
            |menu, result, window, cx| {
                menu.loading = None;
                let Some(group) = menu.group.upgrade() else {
                    return;
                };
                let Ok(listing) = result else {
                    menu.status = Some("Couldn’t load branches.");
                    return;
                };
                menu.status = listing.status;
                menu.field.update(cx, |field, cx| {
                    let query = field.query(cx);
                    field.set_items(Choices::new(listing.choices), window, cx);
                    field.set_selected_values(&[group.current_base()], window, cx);
                    if !query.is_empty() {
                        field.set_query(query, window, cx);
                    }
                });
            },
        ));
        cx.notify();
    }
}

impl Render for Menu {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let loading = self.loading.is_some();
        let busy = self.busy;
        let status = if loading {
            Some("Loading branches…")
        } else {
            self.status
        };
        let menu = cx.weak_entity();
        Combobox::new(&self.field)
            .small()
            .disabled(busy)
            .search_placeholder("Search branches")
            .placeholder("Base branch")
            .menu_width(px(320.))
            .menu_max_h(px(300.))
            .empty(move |_, cx| muted("No matching branches", cx).p(px(8.)))
            .footer(move |_, cx| {
                let menu = menu.clone();
                column()
                    .gap(px(4.))
                    .p(px(4.))
                    .when_some(status, |footer, text| {
                        footer.child(muted(text, cx).text_size(px(12.)))
                    })
                    .child(
                        Button::new("reload-branches")
                            .label("Reload Branches")
                            .small()
                            .ghost()
                            .disabled(loading || busy)
                            .loading(loading)
                            .on_click(move |_, window, cx| {
                                let _ = menu.update(cx, |menu, cx| menu.reload(window, cx));
                            }),
                    )
            })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn branch(remote: &str, branch: &str, default: bool) -> Branch {
        serde_json::from_value(json!({"remote":remote,"branch":branch,"isDefault":default}))
            .unwrap()
    }

    #[test]
    fn branch_names_preserve_nested_paths_and_only_write_base_fields() {
        let choice = branch("upstream", "team/task", true);
        assert_eq!(choice.base.name(), "upstream/team/task");
        assert_eq!(
            json!(choice.base),
            json!({"remote":"upstream","branch":"team/task"})
        );
    }

    #[test]
    fn branch_union_preserves_first_successful_order_and_distinct_remotes() {
        let current = branch("upstream", "team/task", false).base;
        let listing = Listing::merge(
            vec![
                Err(anyhow::anyhow!("unavailable")),
                Ok(vec![]),
                Ok(vec![
                    branch("origin", "main", true),
                    branch("origin", "team/task", false),
                ]),
                Ok(vec![
                    branch("origin", "main", false),
                    branch("upstream", "team/task", true),
                ]),
            ],
            current,
        );
        let rows = &listing.choices;
        assert_eq!(
            rows.iter()
                .map(|row| (row.base.name(), row.caption()))
                .collect::<Vec<_>>(),
            [
                ("origin/main".to_owned(), Some("Default")),
                ("origin/team/task".to_owned(), None),
                ("upstream/team/task".to_owned(), None),
            ]
        );
        assert!(listing.status.is_some());
        assert!(rows[2].matches("UPSTREAM  task"));
        assert!(!rows[1].matches("upstream task"));
        assert!(!rows[2].disabled());
    }

    #[test]
    fn missing_selection_is_visible_but_cannot_be_applied_and_empty_differs_from_failure() {
        let current = branch("fork", "release/v2", false).base;
        let empty = Listing::merge(vec![Ok(vec![branch("", "empty", false)])], current.clone());
        assert_eq!(empty.status, Some("No remote branches"));
        assert_eq!(empty.choices.len(), 1);
        assert!(empty.choices[0].matches("release/v2"));
        assert!(empty.choices[0].disabled());
        let failed = Listing::merge(vec![Err(anyhow::anyhow!("unavailable"))], current);
        assert_eq!(failed.status, Some("Couldn’t load branches."));
    }
}
