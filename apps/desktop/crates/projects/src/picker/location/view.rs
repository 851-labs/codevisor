use desktop_ui::{column, icon, row};
use gpui::{Context, Render, Role, Window, div, list, prelude::*, px};
use gpui_component::{
    ActiveTheme as _, Disableable as _, Sizable as _, button::ButtonVariants as _,
    checkbox::Checkbox, scroll::Scrollbar,
};
use gpui_kit_assets::IconName;

use super::{Panel, RunLocation, Subject, branches::Branches};
use crate::{
    menu::{self, Target},
    setup::{Draft, Location},
    widgets::*,
};

impl Render for RunLocation {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        match &self.panel {
            Panel::Branches { choices, loading } => self
                .branches(choices, loading.is_some(), cx)
                .into_any_element(),
            _ => match self.options.draft() {
                Some(draft) if !self.options.direct => self.combined(draft, cx).into_any_element(),
                _ => self.direct_menu(cx).into_any_element(),
            },
        }
    }
}

impl RunLocation {
    fn direct_menu(&self, cx: &Context<Self>) -> impl IntoElement {
        let active = self.options.matches.target() == Some(Target::Footer);
        let busy = self.saving();
        let menu = menu::bindings(menu_sheet(), cx)
            .child(
                desktop_ui::choices::picker_search(&self.search, "Search run locations", cx)
                    .pl(px(29.))
                    .disabled(busy),
            )
            .child(self.locations(cx));
        if busy {
            return menu.child(spinner("Saving…", cx));
        }
        if let Some(message) = &self.error {
            return menu.child(
                row()
                    .gap_1()
                    .child(
                        div()
                            .min_w_0()
                            .flex_1()
                            .id("location-error")
                            .role(Role::Alert)
                            .max_h(px(32.))
                            .overflow_y_scroll()
                            .text_size(px(12.))
                            .line_height(px(16.))
                            .text_color(cx.theme().danger)
                            .child(message.clone()),
                    )
                    .child(
                        tool("retry-location", IconName::RefreshCw, "Retry save")
                            .when(active, |button| button.bg(cx.theme().list_active))
                            .on_click(cx.listener(|this, _, window, cx| this.confirm(window, cx))),
                    ),
            );
        }
        menu.child(
            row()
                .border_t_1()
                .border_color(cx.theme().border)
                .pt(px(4.))
                .child(
                    menu_action(
                        "manage-project",
                        if self.options.draft().is_some() {
                            "Manage Project…"
                        } else {
                            "Manage projects…"
                        },
                        IconName::Settings,
                        active,
                        cx,
                    )
                    .on_hover(
                        cx.listener(|this, inside, w, cx| {
                            this.hover(Target::Footer, *inside, w, cx)
                        }),
                    )
                    .on_click(cx.listener(|this, _, _, cx| this.manage(cx))),
                ),
        )
    }

    fn locations(&self, cx: &Context<Self>) -> impl IntoElement {
        let matches = &self.options.matches;
        column()
            .w_full()
            .flex_1()
            .min_h_0()
            .id("locations")
            .role(Role::ListBox)
            .aria_label("Run location")
            .children(self.options.rows().map(|(index, location)| {
                let image = match location {
                    Location::ProjectDirectory => IconName::Folder,
                    Location::NewWorktree => IconName::GitBranchPlus,
                };
                let title = location.title();
                menu_choice(
                    title,
                    title.into(),
                    image,
                    self.options.location() == location,
                    matches.active() == Some(index),
                    cx,
                )
                .child(title)
                .on_hover(cx.listener(move |this, inside, w, cx| {
                    this.hover(Target::Row(index), *inside, w, cx)
                }))
                .on_click(cx.listener(move |this, _, window, cx| this.select(location, window, cx)))
            }))
            .when(matches.len() == 0, |view| {
                view.justify_center()
                    .child(caption("No matching run locations", cx).text_center())
            })
    }

    fn combined(&self, draft: &Draft, cx: &Context<Self>) -> impl IntoElement {
        let busy = self.saving();
        let title = if draft.changes().is_some() {
            "Save & Select"
        } else {
            "Select"
        };
        menu::bindings(sheet().gap(px(8.)), cx)
            .child(
                column()
                    .child(heading(draft.project.name.clone()).truncate())
                    .child(caption(draft.project.path().to_owned(), cx).truncate()),
            )
            .child(
                search(&self.search, cx)
                    .aria_label("Search run locations")
                    .disabled(busy),
            )
            .child(
                card(cx)
                    .p(px(4.))
                    .h(px(58.))
                    .flex_none()
                    .child(self.locations(cx)),
            )
            .when(draft.new_worktree(), |view| {
                view.child(self.base_controls(draft, cx))
            })
            .when(draft.location_changed(), |view| {
                view.child(
                    Checkbox::new("remember-location")
                        .label("Remember this run location for this project")
                        .small()
                        .checked(draft.remember)
                        .disabled(busy)
                        .on_change(cx.listener(|this, checked, _, cx| {
                            if let Subject::Project(draft) = &mut this.options.subject {
                                draft.remember = *checked;
                            }
                            cx.notify();
                        })),
                )
            })
            .when_some(self.error.as_ref(), |view, message| {
                view.child(error(message, cx))
            })
            .child(
                row()
                    .mt(gpui::auto())
                    .flex_none()
                    .justify_between()
                    .child(
                        button("location-back", "Back")
                            .disabled(busy)
                            .on_click(cx.listener(|this, _, window, cx| this.back(window, cx))),
                    )
                    .child(
                        button("select-project", title)
                            .primary()
                            .loading(busy)
                            .disabled(busy)
                            .on_click(cx.listener(|this, _, window, cx| this.confirm(window, cx))),
                    ),
            )
    }

    fn base_controls(&self, draft: &Draft, cx: &Context<Self>) -> impl IntoElement {
        let active = self.options.matches.target() == Some(Target::Footer);
        let help = if draft.changes_base() {
            "Saving changes the base branch for future worktrees in this project."
        } else {
            "The worktree will be created when you send your first message."
        };
        column()
            .gap(px(6.))
            .child(
                row().justify_between().gap_2().child("Base branch").child(
                    button("base-branch", "")
                        .ghost()
                        .disabled(self.saving())
                        .when(active, |button| button.bg(cx.theme().list_active))
                        .child(div().max_w(px(240.)).truncate().child(draft.base_label()))
                        .child(icon(IconName::ChevronsUpDown, 13.))
                        .accessibility_label("Base branch")
                        .tooltip(draft.base_label())
                        .on_click(
                            cx.listener(|this, _, window, cx| this.show_branches(window, cx)),
                        ),
                ),
            )
            .child(caption(help, cx))
    }

    fn branch_list(&self, choices: &Branches, cx: &Context<Self>) -> impl IntoElement {
        let matches = &choices.matches;
        let list = list(
            matches.scroll.clone(),
            cx.processor(|this, position, _, cx| {
                let Panel::Branches { choices, .. } = &this.panel else {
                    return div().into_any_element();
                };
                let Some(index) = choices.matches.row(position) else {
                    return div().into_any_element();
                };
                let branch = &choices.rows[index];
                let name = branch.base.display();
                menu_choice(
                    ("branch", index),
                    name.clone(),
                    IconName::GitBranch,
                    branch.selected,
                    choices.matches.active() == Some(index),
                    cx,
                )
                .child(div().flex_1().truncate().child(name))
                .when_some(branch.note, |row, note| row.child(caption(note, cx)))
                .on_hover(cx.listener(move |this, inside, w, cx| {
                    this.hover(Target::Row(index), *inside, w, cx)
                }))
                .on_click(cx.listener(move |this, _, window, cx| this.pick(index, window, cx)))
                .into_any_element()
            }),
        )
        .size_full();
        div()
            .relative()
            .id("branch-results")
            .role(Role::ListBox)
            .aria_label("Remote branches")
            .flex_1()
            .min_h_0()
            .overflow_hidden()
            .child(list)
            .child(Scrollbar::vertical(&matches.scroll))
    }

    fn branches(&self, choices: &Branches, loading: bool, cx: &Context<Self>) -> impl IntoElement {
        let matches = &choices.matches;
        let reload = matches.target() == Some(Target::Footer);
        menu::bindings(menu_sheet(), cx)
            .child(search(&self.branch_search, cx).aria_label("Search branches"))
            .when(loading, |view| view.child(spinner("Loading branches…", cx)))
            .when_some(self.error.as_ref(), |view, message| {
                view.child(error(message, cx))
            })
            .when(!loading && !choices.rows.is_empty(), |view| {
                if matches.len() == 0 {
                    return view.child(caption("No matching branches", cx).text_center());
                }
                view.child(self.branch_list(choices, cx))
            })
            .child(
                row()
                    .mt(gpui::auto())
                    .flex_none()
                    .justify_between()
                    .border_t_1()
                    .border_color(cx.theme().border)
                    .pt(px(5.))
                    .child(
                        button("branch-reload", "Reload Branches")
                            .disabled(loading)
                            .when(reload, |button| button.bg(cx.theme().list_active))
                            .on_click(
                                cx.listener(|this, _, window, cx| this.show_branches(window, cx)),
                            ),
                    )
                    .child(
                        button("branch-cancel", "Cancel")
                            .on_click(cx.listener(|this, _, window, cx| this.back(window, cx))),
                    ),
            )
    }
}
