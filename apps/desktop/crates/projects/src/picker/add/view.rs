use desktop_ui::{column, icon, row};
use gpui::{Context, Render, Role, SharedString, Window, div, prelude::*, px, relative};
use gpui_component::{
    ActiveTheme as _, Disableable as _,
    button::ButtonVariants as _,
    menu::{DropdownMenu, PopupMenuItem},
    scroll::Scrollbar,
    tooltip::Tooltip,
};
use gpui_kit_assets::IconName;

use super::{AddEvent, AddProject, Page};
use crate::{
    catalog::Recent,
    picker::recent::{COLUMNS, Retry},
    widgets::*,
};

impl AddProject {
    fn header(&self, cx: &Context<Self>) -> impl IntoElement {
        let header = row()
            .w_full()
            .gap(px(12.))
            .justify_between()
            .child(heading("Add Project"));
        let Some(name) = self.target.name.as_ref().filter(|_| self.targets.len() > 1) else {
            return header;
        };
        let targets = self.targets.clone();
        let current = self.target.clone();
        let weak = cx.weak_entity();
        header.child(
            button("add-project-machine", "")
                .label(name.clone())
                .accessibility_label(format!("Machine, {name}"))
                .tooltip("The machine the project’s folder is on")
                .max_w(px(254.))
                .disabled(!self.ready_for_action())
                .dropdown_caret(true)
                .dropdown_menu(move |mut menu, _, _| {
                    for route in &targets {
                        let Some(name) = &route.name else { continue };
                        let target = route.clone();
                        let weak = weak.clone();
                        menu = menu.item(
                            PopupMenuItem::new(name.clone())
                                .checked(route.same(&current))
                                .on_click(move |_, _, cx| {
                                    let _ =
                                        weak.update(cx, |this, cx| this.select_target(&target, cx));
                                }),
                        );
                    }
                    menu.scrollable(true).max_h(px(300.))
                }),
        )
    }

    fn tile(&self, folder: &Recent, cx: &Context<Self>) -> impl IntoElement + use<> {
        let selected = self.recent.selected() == Some(folder.path.as_str());
        let path = folder.path.clone();
        let clicked_path = path.clone();
        column()
            .id(SharedString::from(format!("recent-{}", folder.path)))
            .w(relative(1. / COLUMNS as f32))
            .h(px(104.))
            .py(px(4.))
            .px(px(2.))
            .gap(px(4.))
            .items_center()
            .cursor_pointer()
            .role(Role::ListBoxOption)
            .aria_label(folder.name.clone())
            .aria_description(path.clone())
            .aria_selected(selected)
            .tooltip(move |window, cx| Tooltip::new(path.clone()).build(window, cx))
            .child(
                div()
                    .p(px(4.))
                    .rounded(px(6.))
                    .when(selected, |view| view.bg(cx.theme().list_active))
                    .child(icon(IconName::FolderClosed, 48.).text_color(cx.theme().primary)),
            )
            .child(
                div()
                    .max_w_full()
                    .px(px(4.))
                    .rounded(px(4.))
                    .text_size(px(12.))
                    .line_height(px(15.))
                    .line_clamp(2)
                    .text_center()
                    .overflow_hidden()
                    .when(selected, |view| {
                        view.bg(cx.theme().primary)
                            .text_color(cx.theme().primary_foreground)
                    })
                    .child(folder.name.clone()),
            )
            .on_click(
                cx.listener(move |this, click: &gpui::ClickEvent, window, cx| {
                    cx.stop_propagation();
                    if this.adding.is_some() {
                        return;
                    }
                    window.focus(&this.focus, cx);
                    this.add_error = None;
                    this.recent.select(Some(&clicked_path));
                    if click.click_count() == 2 {
                        this.add(cx);
                    }
                    cx.notify();
                }),
            )
    }

    fn grid(&self, cx: &Context<Self>) -> impl IntoElement {
        let mut grid = column()
            .relative()
            .w_full()
            .flex_1()
            .min_h_0()
            .rounded(px(10.))
            .bg(cx.theme().muted)
            .justify_center()
            .items_center()
            .overflow_hidden();
        let empty = self.recent.items.is_empty();
        if let Some((retry, message)) = self.retry() {
            let title = match retry {
                Retry::Projects => "Couldn't Load Projects",
                Retry::Folders => "Couldn't Load Recent Folders",
            };
            grid = grid.gap_2().child(caption(title, cx)).child(
                button("retry-recent", "Try Again")
                    .tooltip(message.to_owned())
                    .on_click(cx.listener(|this, _, _, cx| this.confirm(cx))),
            );
        } else if empty && (self.catalog.is_none() || self.loading.is_some()) {
            grid = grid.child(spinner("Finding Recent Folders", cx));
        } else if empty {
            grid = grid.child(caption("No Recent Folders", cx));
        } else {
            grid = grid
                .child(
                    row()
                        .id("suggestions")
                        .role(Role::ListBox)
                        .aria_label("Recent folders")
                        .size_full()
                        .flex_wrap()
                        .content_start()
                        .items_start()
                        .p(px(8.))
                        .overflow_y_scroll()
                        .track_scroll(&self.scroll)
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.recent.select(None);
                            this.add_error = None;
                            cx.notify();
                        }))
                        .children(self.recent.items.iter().map(|folder| self.tile(folder, cx))),
                )
                .child(Scrollbar::vertical(&self.scroll));
        }
        grid
    }

    fn recent(&self, cx: &Context<Self>) -> impl IntoElement {
        let busy = self.adding.is_some();
        sheet()
            .track_focus(&self.focus)
            .on_key_down(cx.listener(Self::on_key))
            .child(self.header(cx))
            .child(self.grid(cx))
            .when_some(self.add_error.as_ref(), |view, message| {
                view.child(error(message, cx))
            })
            .child(
                row()
                    .gap(px(8.))
                    .flex_wrap()
                    .child(
                        button("choose-folder", "Choose Folder…")
                            .disabled(busy || self.catalog.is_none())
                            .on_click(
                                cx.listener(|this, _, window, cx| this.choose_folder(window, cx)),
                            ),
                    )
                    .child(
                        button("clone-repo", "Clone Repository…")
                            .disabled(busy)
                            .on_click(
                                cx.listener(|this, _, window, cx| {
                                    this.clone_repository(window, cx)
                                }),
                            ),
                    )
                    .child(div().flex_1())
                    .child(
                        button("add-cancel", "Cancel")
                            .disabled(busy)
                            .on_click(cx.listener(|_, _, _, cx| cx.emit(AddEvent::Cancel))),
                    )
                    .child(
                        button("add-folder", "Add")
                            .primary()
                            .loading(busy)
                            .disabled(
                                busy || self.catalog.is_none() || self.recent.selected().is_none(),
                            )
                            .on_click(cx.listener(|this, _, _, cx| this.add(cx))),
                    ),
            )
    }
}

impl Render for AddProject {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        match &self.page {
            Page::Recent => self.recent(cx).into_any_element(),
            Page::Browse(browser) => browser.clone().into_any_element(),
            Page::Git(sheet) => sheet.clone().into_any_element(),
        }
    }
}
