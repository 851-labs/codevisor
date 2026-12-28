use super::*;
use desktop_ui::{ActionButton, Activate, Toggle};
use gpui::{AnyElement, FontWeight, SharedString};
use gpui_component::{
    IconName,
    button::Button,
    input::Input,
    menu::{DropdownMenu, PopupMenuItem},
};

pub(super) trait Screen: Send {
    fn body(&self, ui: &Ui) -> Div;
    fn project_list(&self) -> Option<&projects::Projects> {
        None
    }
    fn choices(&self) -> Option<&dyn chooser::Source> {
        None
    }
    fn in_progress(&self) -> bool {
        false
    }
    fn update_count(&self) -> Option<usize> {
        None
    }
    fn title(&self) -> Option<&str> {
        None
    }
    fn first_setup(&self) -> Option<(&str, Action)> {
        None
    }
}

#[derive(Clone)]
pub(super) struct Ui<'a, 'b> {
    pub pane: &'a SettingsPane,
    pub cx: &'a Context<'b, SettingsPane>,
    pub query: String,
    loading: bool,
}

pub(super) fn line(
    title: impl Into<SharedString>,
    detail: impl Into<SharedString>,
    cx: &App,
) -> Div {
    let detail = detail.into();
    row().gap(px(10.)).child(
        column()
            .flex_1()
            .min_w_0()
            .gap(px(2.))
            .child(div().child(title.into()))
            .when(!detail.is_empty(), |col| col.child(note(detail, cx))),
    )
}

fn note(text: impl Into<SharedString>, cx: &App) -> Div {
    muted(text, cx).text_size(px(12.)).line_height(px(16.))
}

impl<'a, 'b> Ui<'a, 'b> {
    pub fn new(pane: &'a SettingsPane, cx: &'a Context<'b, SettingsPane>) -> Self {
        Self {
            pane,
            cx,
            query: pane.search.read(cx).value().trim().to_lowercase(),
            loading: pane.loading.is_some(),
        }
    }

    pub fn local(&self) -> Self {
        Self {
            loading: false,
            ..self.clone()
        }
    }

    pub fn busy(&self) -> bool {
        self.pane.saving || self.loading
    }

    pub fn button(
        &self,
        id: impl Into<SharedString>,
        label: impl Into<SharedString>,
        action: Action,
    ) -> ActionButton {
        ActionButton::new(
            id.into(),
            self.cx
                .listener(move |pane, _, _, cx| action.invoke(pane, cx)),
        )
        .compact()
        .label(label)
        .disabled(self.busy())
    }

    pub fn toggle(
        &self,
        id: impl Into<SharedString>,
        label: impl Into<SharedString>,
        checked: bool,
        action: Action,
    ) -> Toggle {
        Toggle::new(
            id.into(),
            label,
            checked,
            self.cx
                .listener(move |pane, _, _, cx| action.invoke(pane, cx)),
        )
        .wide()
        .disabled(self.busy())
    }

    pub fn menu(
        &self,
        id: impl Into<SharedString>,
        title: impl Into<SharedString>,
        items: Vec<(String, bool, Action)>,
    ) -> AnyElement {
        let title = title.into();
        self.named_menu(id, title.clone(), title, items)
    }

    pub fn named_menu(
        &self,
        id: impl Into<SharedString>,
        title: impl Into<SharedString>,
        label: impl Into<SharedString>,
        items: Vec<(String, bool, Action)>,
    ) -> AnyElement {
        self.picker_menu(
            Button::new(id.into()).small().compact(),
            title,
            label,
            items,
        )
    }

    pub fn form_menu(
        &self,
        id: impl Into<SharedString>,
        title: impl Into<SharedString>,
        label: impl Into<SharedString>,
        items: Vec<(String, bool, Action)>,
    ) -> AnyElement {
        let button = Button::new(id.into())
            .small()
            .h(px(24.))
            .min_w(px(129.))
            .text_size(px(13.));
        self.picker_menu(button, title, label, items)
    }

    fn picker_menu(
        &self,
        button: Button,
        title: impl Into<SharedString>,
        label: impl Into<SharedString>,
        items: Vec<(String, bool, Action)>,
    ) -> AnyElement {
        let entity = self.cx.weak_entity();
        button
            .label(title)
            .accessibility_label(label)
            .dropdown_caret(true)
            .disabled(self.busy() || items.is_empty())
            .dropdown_menu_with_anchor(gpui::Anchor::TopRight, move |mut menu, _, _| {
                if items.len() > 8 {
                    menu = menu.scrollable(true).max_h(px(300.));
                }
                for (label, checked, action) in &items {
                    let entity = entity.clone();
                    let action = action.clone();
                    let selected = *checked;
                    menu = menu.item(
                        PopupMenuItem::new(label.clone())
                            .checked(selected)
                            .on_click(move |_, _, cx| {
                                if !selected {
                                    let _ = entity.update(cx, |pane, cx| action.invoke(pane, cx));
                                }
                            }),
                    );
                }
                menu
            })
            .into_any_element()
    }

    pub fn context_item(
        &self,
        label: &'static str,
        action: Action,
    ) -> impl Fn() -> PopupMenuItem + use<> {
        let entity = self.cx.weak_entity();
        let disabled = self.busy();
        move || {
            let entity = entity.clone();
            let action = action.clone();
            PopupMenuItem::new(label)
                .disabled(disabled)
                .on_click(move |_, _, cx| {
                    let _ = entity.update(cx, |pane, cx| action.invoke(pane, cx));
                })
        }
    }

    pub fn note(&self, text: impl Into<SharedString>) -> Div {
        note(text, self.cx)
    }

    pub fn section(&self, title: impl Into<SharedString>, rows: Vec<Div>) -> Div {
        let title = title.into();
        let theme = self.cx.theme();
        let count = rows.len();
        column()
            .gap(px(6.))
            .flex_none()
            .w_full()
            .when(!title.is_empty(), |group| {
                group.child(div().font_weight(FontWeight::SEMIBOLD).child(title))
            })
            .child(
                column()
                    .w_full()
                    .overflow_hidden()
                    .rounded(px(10.))
                    .bg(theme.group_box)
                    .border_1()
                    .border_color(theme.border)
                    .px(px(12.))
                    .children(rows.into_iter().enumerate().map(|(index, item)| {
                        item.w_full()
                            .flex_none()
                            .py(px(9.))
                            .min_h(px(42.))
                            .when(index + 1 < count, |item| {
                                item.border_b_1().border_color(theme.border)
                            })
                    })),
            )
    }

    pub fn line(&self, title: impl Into<SharedString>, detail: impl Into<SharedString>) -> Div {
        line(title, detail, self.cx)
    }

    pub fn connect(&self, detail: &'static str) -> Div {
        if self.pane.machine.is_some() && self.pane.client().is_none() {
            return self.link(
                "open-machines",
                "Choose a machine",
                detail,
                Action::go(Page::Tab(SettingsTab::Machines)),
            );
        }
        self.link(
            "connect-server",
            "Connect to a server",
            detail,
            Action::event(SettingsEvent::Connect),
        )
    }

    pub fn link(
        &self,
        id: impl Into<SharedString>,
        title: impl Into<SharedString>,
        detail: impl Into<SharedString>,
        action: Action,
    ) -> Div {
        let detail = detail.into();
        let title = title.into();
        let theme = self.cx.theme();
        div().child(
            self.link_row(row(), id, &title, &detail, action)
                .gap(px(8.))
                .rounded(px(5.))
                .child(
                    column()
                        .flex_1()
                        .min_w_0()
                        .gap(px(2.))
                        .child(div().truncate().child(title))
                        .when(!detail.is_empty(), |col| {
                            col.child(self.note(detail).truncate())
                        }),
                )
                .child(icon(IconName::ChevronRight, 14.).text_color(theme.muted_foreground)),
        )
    }

    pub fn link_row(
        &self,
        row: Div,
        id: impl Into<SharedString>,
        title: &SharedString,
        detail: &SharedString,
        action: Action,
    ) -> gpui::Stateful<Div> {
        let theme = self.cx.theme();
        row.id(id.into())
            .role(gpui::Role::Button)
            .aria_label(title.clone())
            .when(!detail.is_empty(), |row| {
                row.aria_description(detail.clone())
            })
            .focusable()
            .tab_index(0)
            .focus_visible(|s| s.bg(theme.list_hover))
            .cursor_pointer()
            .hover(|s| s.bg(theme.list_hover))
            .on_activate(
                self.cx
                    .listener(move |pane, _, _, cx| action.invoke(pane, cx)),
            )
    }

    pub fn search(&self) -> Div {
        div().flex_none().child(
            Input::new(&self.pane.search)
                .small()
                .cleanable(true)
                .prefix(icon(IconName::Search, 14.))
                .aria_label("Search"),
        )
    }

    pub fn matches(&self, text: &str) -> bool {
        self.query.is_empty() || text.to_lowercase().contains(&self.query)
    }

    pub fn empty(&self, text: &'static str) -> Div {
        row().justify_center().py(px(12.)).child(self.note(text))
    }

    pub fn stack(&self) -> Div {
        column().w_full().flex_none().gap(px(18.))
    }

    pub fn actions(&self) -> Div {
        row().gap(px(6.)).flex_wrap().justify_end().flex_none()
    }

    pub fn confirmation(&self, confirm: &Confirmation) -> Div {
        let action = confirm.action.clone();
        self.stack()
            .child(
                div()
                    .font_weight(FontWeight::SEMIBOLD)
                    .child(confirm.title.clone()),
            )
            .child(div().child(confirm.detail.clone()))
            .child(
                self.actions()
                    .child(self.button("cancel", "Cancel", Action::new(SettingsPane::dismiss)))
                    .child(
                        self.button(
                            "confirm",
                            confirm.submit,
                            Action::new(move |pane, cx| {
                                pane.confirmation = None;
                                action.invoke(pane, cx);
                            }),
                        )
                        .map(|button| {
                            if confirm.destructive {
                                button.danger()
                            } else {
                                button.primary()
                            }
                        }),
                    ),
            )
    }
}
