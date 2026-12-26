use std::ops::Range;

use desktop_ui::{column, icon, row};
use gpui::{Context, Render, Role, Window, div, prelude::*, px, uniform_list};
use gpui_component::{
    ActiveTheme as _, Disableable as _, Sizable as _, button::ButtonVariants as _, input::Input,
    scroll::Scrollbar, tooltip::Tooltip,
};
use gpui_kit_assets::IconName;

use super::{Browser, Mode, trail::Column};
use crate::widgets::*;

const COLUMN_WIDTH: f32 = 224.;

impl Browser {
    fn header(&self, cx: &Context<Self>) -> impl IntoElement {
        let can_go_up = self
            .trail
            .columns
            .first()
            .is_some_and(|first| first.listing.parent.is_some());
        let disabled = self.busy() || self.mode != Mode::Browse;
        let eye = if self.hidden {
            IconName::Eye
        } else {
            IconName::EyeOff
        };
        let label = if self.hidden {
            "Hide Hidden Folders"
        } else {
            "Show Hidden Folders"
        };
        row()
            .gap(px(3.))
            .px(px(16.))
            .py(px(10.))
            .child(heading("Choose Folder"))
            .when_some(self.route.name.clone(), |view, name| {
                view.child(caption(name, cx).min_w_0().truncate().ml(px(6.)))
            })
            .child(div().flex_1())
            .child(
                tool("home", IconName::House, "Home")
                    .disabled(disabled)
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.list("~".into(), super::Destination::Open, cx)
                    })),
            )
            .child(
                tool("up", IconName::ArrowUp, "Show Parent Folder")
                    .disabled(disabled || !can_go_up)
                    .on_click(cx.listener(|this, _, _, cx| this.up(cx))),
            )
            .child(
                tool("go-to", IconName::FolderSearch, "Go to Folder…")
                    .disabled(disabled)
                    .on_click(cx.listener(|this, _, window, cx| this.edit(Mode::GoTo, window, cx))),
            )
            .child(
                tool("hidden", eye, label)
                    .toggled(self.hidden)
                    .disabled(disabled)
                    .on_click(cx.listener(|this, _, _, cx| this.toggle_hidden(cx))),
            )
    }

    fn path_bar(&self, cx: &Context<Self>) -> impl IntoElement {
        row()
            .px(px(16.))
            .pb(px(10.))
            .gap(px(6.))
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .child(Input::new(&self.path).small().aria_label("Go to folder")),
            )
            .child(
                button("go", "Go")
                    .loading(self.loading.is_some())
                    .disabled(self.busy())
                    .on_click(cx.listener(|this, _, _, cx| this.go(cx))),
            )
            .child(
                tool("hide-path", IconName::CircleX, "Hide the path field")
                    .on_click(cx.listener(|this, _, _, cx| this.cancel(cx))),
            )
    }

    fn entry(&self, col: usize, index: usize, cx: &Context<Self>) -> impl IntoElement + use<> {
        let directory = &self.trail.columns[col];
        let entry = &directory.listing.entries[index];
        let selected = directory.selected == Some(index);
        let active = col == self.trail.active;
        option_row(
            ("directory", index),
            px(26.),
            entry.name.clone(),
            selected,
            cx,
        )
        .when(selected && active, |row| {
            row.bg(cx.theme().primary)
                .text_color(cx.theme().primary_foreground)
        })
        .child(
            icon(IconName::FolderClosed, 15.)
                .when(!selected || !active, |i| i.text_color(cx.theme().primary)),
        )
        .child(
            div()
                .flex_1()
                .min_w_0()
                .truncate()
                .child(entry.name.clone()),
        )
        .when(entry.is_git_repo, |row| {
            row.child(
                div()
                    .text_size(px(10.))
                    .px(px(5.))
                    .rounded_full()
                    .bg(cx.theme().foreground.opacity(0.10))
                    .child("git"),
            )
        })
        .child(icon(IconName::ChevronRight, 11.))
        .on_click(cx.listener(move |this, _, window, cx| this.select(col, index, window, cx)))
    }

    fn folder_column(&self, col: usize, state: &Column, cx: &Context<Self>) -> impl IntoElement {
        let count = state.listing.entries.len();
        let list = uniform_list(
            ("entries", col),
            count,
            cx.processor(move |this, range: Range<usize>, _, cx| {
                range.map(|i| this.entry(col, i, cx)).collect()
            }),
        )
        .track_scroll(&state.scroll)
        .size_full();
        column()
            .relative()
            .w(px(COLUMN_WIDTH))
            .h_full()
            .p(px(3.))
            .flex_none()
            .border_r_1()
            .border_color(cx.theme().border)
            .overflow_hidden()
            .id(("folder-column", col))
            .role(Role::ListBox)
            .aria_label(state.listing.path.clone())
            .when(count > 0, |view| {
                view.child(list).child(Scrollbar::vertical(&state.scroll))
            })
            .when(count == 0, |view| {
                view.items_center()
                    .justify_center()
                    .child(caption("No subfolders", cx))
            })
    }

    fn columns(&self, cx: &Context<Self>) -> impl IntoElement {
        let loading = self.loading.is_some() && self.mode == Mode::Browse;
        div()
            .relative()
            .w_full()
            .flex_1()
            .min_h_0()
            .overflow_hidden()
            .border_y_1()
            .border_color(cx.theme().border)
            .bg(cx.theme().background)
            .child(
                row()
                    .id("directory-columns")
                    .size_full()
                    .items_start()
                    .overflow_x_scroll()
                    .track_scroll(&self.trail.scroll)
                    .children(
                        self.trail
                            .columns
                            .iter()
                            .enumerate()
                            .map(|(i, col)| self.folder_column(i, col, cx)),
                    )
                    .when(loading, |view| {
                        view.child(
                            column()
                                .flex_none()
                                .w(px(COLUMN_WIDTH))
                                .h_full()
                                .justify_center()
                                .child(spinner("Opening folder…", cx)),
                        )
                    })
                    .when(!loading && self.trail.directory().is_none(), |view| {
                        view.child(
                            column()
                                .flex_none()
                                .w(px(COLUMN_WIDTH))
                                .h_full()
                                .justify_center()
                                .items_center()
                                .child(
                                    icon(IconName::FolderX, 24.)
                                        .text_color(cx.theme().muted_foreground),
                                )
                                .child(caption("Can't Open Folder", cx))
                                .when(self.trail.path().is_some(), |view| {
                                    view.gap(px(8.)).child(
                                        button("retry-folder", "Retry")
                                            .disabled(
                                                self.mode != Mode::Browse || !self.route.live(),
                                            )
                                            .on_click(
                                                cx.listener(|this, _, _, cx| this.retry_child(cx)),
                                            ),
                                    )
                                }),
                        )
                    }),
            )
            .child(Scrollbar::horizontal(&self.trail.scroll))
    }

    fn footer(&self, cx: &Context<Self>) -> impl IntoElement {
        let disabled = self.busy() || self.mode != Mode::Browse || !self.route.live();
        let path = self.trail.path().unwrap_or("").to_owned();
        row()
            .px(px(16.))
            .py(px(12.))
            .gap(px(8.))
            .child(
                button("new-folder", "New Folder…")
                    .disabled(disabled || self.trail.directory().is_none())
                    .on_click(
                        cx.listener(|this, _, window, cx| this.edit(Mode::Create, window, cx)),
                    ),
            )
            .child(
                caption(path.clone(), cx)
                    .id("folder-path")
                    .aria_label(path.clone())
                    .flex_1()
                    .min_w_0()
                    .overflow_hidden()
                    .whitespace_nowrap()
                    .text_ellipsis_start()
                    .cursor_pointer()
                    .tooltip(move |window, cx| Tooltip::new(path.clone()).build(window, cx))
                    .on_click(cx.listener(|this, _, window, cx| this.edit(Mode::GoTo, window, cx))),
            )
            .child(
                button("browser-cancel", "Cancel")
                    .disabled(self.writing.is_some())
                    .on_click(cx.listener(|this, _, _, cx| this.cancel(cx))),
            )
            .child(
                button("choose", "Choose")
                    .primary()
                    .disabled(disabled || self.trail.chosen().is_none())
                    .loading(self.writing.is_some())
                    .on_click(cx.listener(|this, _, _, cx| this.choose(cx))),
            )
    }

    fn new_folder(&self, cx: &Context<Self>) -> impl IntoElement {
        let name = self.name.read(cx).value();
        let validation = self
            .trail
            .directory()
            .and_then(|dir| dir.child_path(&name).err());
        let message = self.error.clone().or_else(|| {
            validation
                .as_ref()
                .filter(|_| !name.is_empty())
                .map(ToString::to_string)
        });
        sheet()
            .gap(px(18.))
            .child(
                column()
                    .gap_1()
                    .items_center()
                    .child(heading("New Folder"))
                    .child(
                        caption(self.trail.path().unwrap_or("").to_owned(), cx)
                            .overflow_hidden()
                            .whitespace_nowrap()
                            .text_ellipsis_start(),
                    ),
            )
            .child(
                card(cx)
                    .p(px(12.))
                    .gap_2()
                    .child(
                        row().gap_3().child("Name").child(
                            div().flex_1().min_w_0().child(
                                Input::new(&self.name)
                                    .small()
                                    .aria_label("Folder name")
                                    .disabled(self.busy()),
                            ),
                        ),
                    )
                    .when_some(message, |view, text| view.child(error(&text, cx))),
            )
            .child(
                row()
                    .mt(gpui::auto())
                    .flex_none()
                    .justify_between()
                    .child(
                        button("create-cancel", "Cancel")
                            .disabled(self.busy())
                            .on_click(cx.listener(|this, _, _, cx| this.cancel(cx))),
                    )
                    .child(
                        button("create-folder", "Create")
                            .primary()
                            .loading(self.busy())
                            .disabled(self.busy() || validation.is_some())
                            .on_click(cx.listener(|this, _, _, cx| this.create(cx))),
                    ),
            )
    }
}

impl Render for Browser {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if std::mem::take(&mut self.restore_focus) {
            window.focus(&self.focus, cx);
        }
        let container = column()
            .size_full()
            .min_h_0()
            .min_w_0()
            .track_focus(&self.focus)
            .capture_action(cx.listener(Self::on_escape))
            .on_key_down(cx.listener(Self::on_key));
        if self.mode == Mode::Create {
            return container.child(self.new_folder(cx));
        }
        container
            .child(self.header(cx))
            .when(self.mode == Mode::GoTo, |view| {
                view.child(self.path_bar(cx))
            })
            .child(self.columns(cx))
            .when_some(self.error.as_ref(), |view, message| {
                view.child(error(message, cx).px(px(16.)).pt(px(8.)))
            })
            .child(self.footer(cx))
    }
}
