use std::rc::Rc;

use desktop_core::Client;
use desktop_ui::{column, icon, row, run};
use gpui::{
    App, Context, Entity, EventEmitter, FocusHandle, Focusable, KeyDownEvent, Render, Role,
    ScrollHandle, Task, Window, div, prelude::*, px, relative,
};
use gpui_component::{
    ActiveTheme as _, Disableable as _, button::ButtonVariants as _, scroll::Scrollbar,
    tooltip::Tooltip,
};
use gpui_kit_assets::IconName;

use super::AddEvent;
use crate::{
    browser::Browser,
    catalog::{self, Catalog, Recent},
    git::CloneSheet,
    widgets::*,
};

pub(super) struct AddProject {
    client: Client,
    catalog: Option<Rc<Catalog>>,
    focus: FocusHandle,
    scroll: ScrollHandle,
    recent: Vec<Recent>,
    selected: Option<usize>,
    loading: Option<Task<()>>,
    load_error: Option<String>,
    adding: Option<Task<()>>,
    add_error: Option<String>,
    page: Page,
}

enum Page {
    Recent,
    Browse(Entity<Browser>),
    Git(Entity<CloneSheet>),
}

const COLUMNS: usize = 4;

impl EventEmitter<AddEvent> for AddProject {}

impl AddProject {
    pub fn new(
        client: Client,
        catalog: Option<Rc<Catalog>>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let focus = cx.focus_handle();
        window.focus(&focus, cx);
        let mut add = Self {
            client,
            catalog,
            focus,
            scroll: ScrollHandle::new(),
            recent: vec![],
            selected: None,
            loading: None,
            load_error: None,
            adding: None,
            add_error: None,
            page: Page::Recent,
        };
        add.load(cx);
        add
    }

    pub(super) fn catalog_ready(&mut self, catalog: Rc<Catalog>, cx: &mut Context<Self>) {
        catalog.suggestions(&mut self.recent);
        self.catalog = Some(catalog);
        cx.notify();
    }

    fn load(&mut self, cx: &mut Context<Self>) {
        self.load_error = None;
        self.selected = None;
        let client = self.client.clone();
        self.loading = Some(run(
            cx,
            async move { catalog::recommendations(&client).await },
            |this, result, _| {
                this.loading = None;
                match result {
                    Ok(mut recent) => {
                        if let Some(catalog) = &this.catalog {
                            catalog.suggestions(&mut recent);
                        }
                        this.recent = recent;
                    }
                    Err(err) => this.load_error = Some(err.to_string()),
                }
            },
        ));
        cx.notify();
    }

    fn show_child<T: EventEmitter<AddEvent> + 'static>(
        &self,
        child: &Entity<T>,
        window: &Window,
        cx: &mut Context<Self>,
    ) {
        cx.subscribe_in(
            child,
            window,
            |this, _, event: &AddEvent, window, cx| match event {
                AddEvent::Cancel => {
                    this.page = Page::Recent;
                    window.focus(&this.focus, cx);
                    cx.notify();
                }
                AddEvent::Added(project) => cx.emit(AddEvent::Added(project.clone())),
            },
        )
        .detach();
    }

    fn browse(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let browser = cx.new(|cx| Browser::new(self.client.clone(), window, cx));
        self.show_child(&browser, window, cx);
        self.page = Page::Browse(browser);
        cx.notify();
    }

    fn clone_repository(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let sheet = cx.new(|cx| CloneSheet::new(self.client.clone(), window, cx));
        self.show_child(&sheet, window, cx);
        self.page = Page::Git(sheet);
        cx.notify();
    }

    fn add(&mut self, cx: &mut Context<Self>) {
        if self.adding.is_some() {
            return;
        }
        let Some(folder) = self.selected.and_then(|i| self.recent.get(i)) else {
            return;
        };
        let path = folder.path.clone();
        let client = self.client.clone();
        self.add_error = None;
        self.adding = Some(run(
            cx,
            async move { catalog::add_folder(&client, &path).await },
            |this, result, cx| {
                this.adding = None;
                match result {
                    Ok(project) => cx.emit(AddEvent::Added(project)),
                    Err(err) => this.add_error = Some(err.to_string()),
                }
            },
        ));
        cx.notify();
    }

    fn on_key(&mut self, event: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        if event.keystroke.modifiers.modified() || self.adding.is_some() {
            return;
        }
        match event.keystroke.key.as_str() {
            "escape" => cx.emit(AddEvent::Cancel),
            "enter" if !event.is_held && self.focus.is_focused(window) => self.add(cx),
            key @ ("up" | "down" | "left" | "right")
                if self.catalog.is_some() && !self.recent.is_empty() =>
            {
                let offset = match key {
                    "up" => -(COLUMNS as isize),
                    "down" => COLUMNS as isize,
                    "left" => -1,
                    _ => 1,
                };
                let index = self.selected.map_or(0, |index| {
                    index
                        .saturating_add_signed(offset)
                        .min(self.recent.len() - 1)
                });
                self.selected = Some(index);
                self.add_error = None;
                self.scroll.scroll_to_item(index);
                cx.notify();
            }
            _ => return,
        }
        cx.stop_propagation();
    }

    fn tile(&self, index: usize, folder: &Recent, cx: &Context<Self>) -> impl IntoElement + use<> {
        let selected = self.selected == Some(index);
        let path = folder.path.clone();
        column()
            .id(("recent", index))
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
                    .child(icon(IconName::FolderClosed, 46.).text_color(cx.theme().primary)),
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
                    this.selected = Some(index);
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
        if self.loading.is_some() || self.catalog.is_none() {
            grid = grid.child(spinner("Finding Recent Folders", cx));
        } else if let Some(message) = &self.load_error {
            grid = grid
                .gap_2()
                .child(caption("Couldn't Load Recent Folders", cx))
                .child(
                    button("retry-recent", "Try Again")
                        .tooltip(message.clone())
                        .on_click(cx.listener(|this, _, _, cx| this.load(cx))),
                );
        } else if self.recent.is_empty() {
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
                            this.selected = None;
                            this.add_error = None;
                            cx.notify();
                        }))
                        .children(
                            self.recent
                                .iter()
                                .enumerate()
                                .map(|(index, folder)| self.tile(index, folder, cx)),
                        ),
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
            .child(heading("Add Project"))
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
                            .disabled(busy)
                            .on_click(cx.listener(|this, _, window, cx| this.browse(window, cx))),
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
                            .disabled(busy || self.selected.is_none())
                            .on_click(cx.listener(|this, _, _, cx| this.add(cx))),
                    ),
            )
    }
}

impl Focusable for AddProject {
    fn focus_handle(&self, cx: &App) -> FocusHandle {
        match &self.page {
            Page::Recent => self.focus.clone(),
            Page::Browse(browser) => browser.focus_handle(cx),
            Page::Git(sheet) => sheet.focus_handle(cx),
        }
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
