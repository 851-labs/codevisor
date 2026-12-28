mod sizing;

use desktop_ui::{column, icon, row};
use gpui::{Context, IntoElement, Render, Role, SharedString, Window, div, list, prelude::*, px};
use gpui_component::{
    ActiveTheme as _, Disableable as _,
    menu::{ContextMenuExt, PopupMenuItem},
    scroll::Scrollbar,
    tooltip::Tooltip,
};
use gpui_kit_assets::IconName;

use super::{Entry, Page, Peers, ProjectPicker};
use crate::{
    ProjectEvent,
    menu::{self, Target},
    widgets::*,
};

impl Render for ProjectPicker {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        match &self.page {
            Page::Projects => self.projects(cx).into_any_element(),
            Page::Opening | Page::Preparing(_) => self.opening(cx).into_any_element(),
            Page::Add(add) => add.clone().into_any_element(),
            Page::Checkout(sheet) => sheet.clone().into_any_element(),
            Page::Location(location) => location.clone().into_any_element(),
        }
    }
}

impl ProjectPicker {
    fn projects(&self, cx: &Context<Self>) -> impl IntoElement {
        let partial = matches!(self.peers, Peers::Loaded { partial: true });
        let reload = if partial {
            "Some machines didn’t respond. Reload projects"
        } else {
            "Reload Projects"
        };
        menu::bindings(menu_sheet(), cx)
            .child(
                row()
                    .gap_1()
                    .child(
                        div().min_w_0().flex_1().child(
                            desktop_ui::choices::picker_search(&self.search, "Search projects", cx)
                                .pl(px(29.)),
                        ),
                    )
                    .when(self.combined() || partial || self.error.is_some(), |view| {
                        view.child(
                            tool("reload-projects", IconName::RefreshCw, reload)
                                .disabled(self.busy())
                                .on_click(
                                    cx.listener(|this, _, window, cx| this.reload(window, cx)),
                                ),
                        )
                    }),
            )
            .child(self.list(cx))
            .when(self.busy(), |view| {
                view.child(spinner("Loading projects…", cx))
            })
            .when_some(self.error.as_ref(), |view, message| {
                view.child(error(message, cx))
            })
            .child(self.footer(cx))
    }

    fn opening(&self, cx: &Context<Self>) -> impl IntoElement {
        let panel = if matches!(self.entry, Entry::Menu(_) | Entry::PendingLocation(_)) {
            menu_sheet()
        } else {
            sheet()
        };
        menu::bindings(panel, cx)
            .when(matches!(self.entry, Entry::Checkout(_)), |view| {
                view.h_auto()
            })
            .track_focus(&self.opening_focus)
            .child(heading(match self.entry {
                Entry::Checkout(_) => "Set Up Project",
                Entry::AddProject { .. } => "Add Project",
                Entry::Menu(crate::PickerTarget::Projects(_)) => "Projects",
                _ => "Run location",
            }))
            .when(self.busy(), |view| {
                view.child(spinner("Loading project…", cx))
            })
            .when_some(self.error.as_ref(), |view, message| {
                view.child(error(message, cx))
            })
            .child(
                row()
                    .mt(gpui::auto())
                    .justify_between()
                    .child(
                        button(
                            "cancel-open",
                            if self.routes.current.live() {
                                "Cancel"
                            } else {
                                "Close"
                            },
                        )
                        .on_click(cx.listener(|_, _, _, cx| cx.emit(ProjectEvent::Close))),
                    )
                    .when(self.routes.current.live(), |row| {
                        row.child(
                            button("retry-open", "Try Again")
                                .disabled(self.busy())
                                .on_click(
                                    cx.listener(|this, _, window, cx| this.reload(window, cx)),
                                ),
                        )
                    }),
            )
    }

    fn list(&self, cx: &Context<Self>) -> impl IntoElement {
        let matches = &self.choices.matches;
        let count = matches.len();
        let list = list(
            matches.scroll.clone(),
            cx.processor(|this, position, _, cx| {
                let Some(index) = this.choices.matches.row(position) else {
                    return div().into_any_element();
                };
                let item = this.project_row(index, cx);
                if !this.choices.divider_before(position) {
                    return item.into_any_element();
                }
                column()
                    .w_full()
                    .child(
                        div()
                            .h(px(11.))
                            .pl(px(31.))
                            .pr(px(11.))
                            .py(px(5.))
                            .child(div().h(px(1.)).bg(cx.theme().border)),
                    )
                    .child(item)
                    .into_any_element()
            }),
        )
        .size_full();

        column()
            .relative()
            .id("project-results")
            .role(Role::ListBox)
            .aria_label("Projects")
            .aria_value(desktop_ui::choices::result_count(count))
            .w_full()
            .flex_1()
            .min_h_0()
            .overflow_hidden()
            .justify_center()
            .when(count > 0, |view| {
                view.child(list).child(Scrollbar::vertical(&matches.scroll))
            })
            .when(count == 0 && !self.busy() && self.error.is_none(), |view| {
                view.child(caption("No matching projects", cx).text_center())
            })
    }

    fn project_row(&self, index: usize, cx: &Context<Self>) -> impl IntoElement + use<> {
        let choice = &self.choices.rows[index];
        let key = SharedString::from(choice.key.clone());
        let click = key.clone();
        let weak = cx.weak_entity();
        let project = choice.project();
        let member = choice.member(self.machine_id());
        let missing = project.is_some() && member.is_none();
        let (name, path, image) = match project {
            None => ("No project", "", IconName::Folders),
            Some(project) => (
                project.name.as_str(),
                member.map_or("", |p| p.path()),
                IconName::Folder,
            ),
        };
        let active = self.choices.matches.active() == Some(index);
        let description = if missing {
            let machine = self
                .routes
                .current
                .name
                .as_deref()
                .unwrap_or("this machine");
            format!("Set up on {machine}")
        } else {
            path.to_owned()
        };
        let label = if description.is_empty() {
            name.into()
        } else {
            format!("{name}  {description}")
        };
        let (star, action) = if choice.favorite {
            (IconName::StarOff, "Remove from Favorites")
        } else {
            (IconName::Star, "Add to Favorites")
        };
        menu_choice(key.clone(), label, image, choice.selected, active, cx)
            .aria_label(name.to_owned())
            .aria_description(description)
            .aria_value(if choice.favorite { "Favorite" } else { "" })
            .child(div().min_w_0().truncate().child(name.to_owned()))
            .child(div().flex_1())
            .when(missing, |item| {
                item.child(caption("Set Up…", cx).flex_none())
            })
            .when(self.combined() && !path.is_empty(), |item| {
                item.child(
                    caption(path.to_owned(), cx)
                        .max_w(gpui::relative(0.48))
                        .truncate(),
                )
            })
            .when(
                self.combined() && member.is_some_and(|p| p.is_git()),
                |item| item.child(icon(IconName::ChevronRight, 12.)),
            )
            .child(self.star(index, star, action, cx))
            .on_hover(cx.listener(move |this, inside, window, cx| {
                this.hover(Target::Row(index), *inside, window, cx);
            }))
            .on_click(cx.listener(move |this, _, window, cx| {
                if let Some(index) = this.choices.index(&click) {
                    this.pick(index, window, cx);
                }
            }))
            .context_menu(move |menu, _, _| {
                let weak = weak.clone();
                let key = key.clone();
                menu.item(PopupMenuItem::new(action).on_click(move |_, window, cx| {
                    let _ = weak.update(cx, |this, cx| this.toggle(&key, window, cx));
                }))
            })
    }

    fn star(
        &self,
        index: usize,
        image: IconName,
        action: &'static str,
        cx: &Context<Self>,
    ) -> impl IntoElement + use<> {
        let key = self.choices.rows[index].key.clone();
        let active = self.choices.matches.active() == Some(index);
        let focused = active && self.choices.star_focused;
        let shortcut = if cx.platform_info().is_mac() {
            "⌘⇧F"
        } else {
            "Ctrl+Shift+F"
        };
        row()
            .id(("favorite", index))
            .role(Role::Button)
            .aria_label(action)
            .aria_keyshortcuts(shortcut)
            .tooltip(move |w, cx| Tooltip::new(format!("{action} ({shortcut})")).build(w, cx))
            .flex_none()
            .w(px(22.))
            .h(px(22.))
            .justify_center()
            .rounded(px(5.))
            .cursor_pointer()
            .when(focused, |star| {
                star.border_1()
                    .border_color(cx.theme().primary)
                    .aria_active_descendant()
            })
            .when(!active, |star| star.opacity(0.))
            .hover(|style| style.bg(cx.theme().foreground.opacity(0.10)))
            .child(
                desktop_ui::system_icon(
                    if matches!(image, IconName::StarOff) {
                        "star.slash"
                    } else {
                        "star"
                    },
                    image,
                    14,
                )
                .points(12)
                .natural_size(),
            )
            .on_click(cx.listener(move |this, _, window, cx| {
                cx.stop_propagation();
                this.toggle(&key, window, cx);
            }))
    }

    fn footer(&self, cx: &Context<Self>) -> impl IntoElement {
        let (title, image) = if !self.combined() {
            ("Manage projects…", IconName::Settings)
        } else {
            ("Add Project…", IconName::Plus)
        };
        let active = self.choices.matches.target() == Some(Target::Footer);
        row()
            .group("project-footer")
            .flex_none()
            .border_t_1()
            .border_color(cx.theme().border)
            .pt(px(4.))
            .child(
                menu_action("project-action", title, image, active, cx)
                    .on_hover(
                        cx.listener(|this, inside, w, cx| {
                            this.hover(Target::Footer, *inside, w, cx)
                        }),
                    )
                    .on_click(cx.listener(|this, _, window, cx| this.footer_action(window, cx))),
            )
            .when(
                !self.combined() && self.routes.current.name.is_some(),
                |view| {
                    let target = self.routes.current.clone();
                    view.child(
                        tool("add-project", IconName::Plus, "Add Project…")
                            .when(!active, |button| button.opacity(0.))
                            .group_hover("project-footer", |button| button.opacity(1.))
                            .on_click(cx.listener(move |this, _, _, cx| {
                                if matches!(this.page, Page::Projects)
                                    && target.same(&this.routes.current)
                                {
                                    this.emit_add_target(cx);
                                }
                            })),
                    )
                },
            )
            .when(self.combined(), |view| {
                view.child(
                    button("cancel", "Cancel")
                        .on_click(cx.listener(|_, _, _, cx| cx.emit(ProjectEvent::Close))),
                )
            })
    }
}
