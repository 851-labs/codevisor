use super::*;
use std::rc::Rc;

pub(super) struct MenuItem {
    title: SharedString,
    dangerous: bool,
    action: Rc<dyn Fn(&mut App)>,
}
impl MenuItem {
    pub(super) fn danger(mut self) -> Self {
        self.dangerous = true;
        self
    }
}

impl View<'_, '_> {
    pub(super) fn button(
        &self,
        id: impl Into<SharedString>,
        title: impl Into<SharedString>,
        action: impl Fn(&mut MachinesPane, &mut Context<MachinesPane>) + 'static,
    ) -> Button {
        Button::new(id.into())
            .small()
            .compact()
            .label(title)
            .disabled(self.pane.write.is_some())
            .on_click(self.cx.listener(move |pane, _, _, cx| action(pane, cx)))
    }

    pub(super) fn icon_button(
        &self,
        id: impl Into<SharedString>,
        symbol: IconName,
        title: &'static str,
        action: impl Fn(&mut MachinesPane, &mut Context<MachinesPane>) + 'static,
    ) -> Button {
        Button::new(id.into())
            .small()
            .ghost()
            .icon(symbol)
            .accessibility_label(title)
            .tooltip(title)
            .disabled(self.pane.write.is_some())
            .on_click(self.cx.listener(move |pane, _, _, cx| action(pane, cx)))
    }

    pub(super) fn item(
        &self,
        title: impl Into<SharedString>,
        action: impl Fn(&mut MachinesPane, &mut Context<MachinesPane>) + 'static,
    ) -> MenuItem {
        let entity = self.cx.weak_entity();
        MenuItem {
            title: title.into(),
            dangerous: false,
            action: Rc::new(move |cx| {
                let _ = entity.update(cx, |pane, cx| {
                    if matches!(pane.page, Page::Main)
                        && pane.write.is_none()
                        && pane.confirmation.is_none()
                    {
                        action(pane, cx);
                    }
                });
            }),
        }
    }

    pub(super) fn stack(&self) -> Div {
        column().w_full().flex_none().gap(px(18.))
    }

    pub(super) fn actions(&self) -> Div {
        row()
            .w_full()
            .flex_wrap()
            .justify_end()
            .gap(px(6.))
            .flex_none()
    }

    pub(super) fn note(&self, text: impl Into<SharedString>) -> Div {
        muted(text, self.cx).text_size(px(12.)).line_height(px(16.))
    }

    pub(super) fn warning(&self, text: impl Into<SharedString>) -> Div {
        self.note(text).text_color(self.cx.theme().danger)
    }

    pub(super) fn heading(&self, text: impl Into<SharedString>) -> Div {
        div().font_weight(FontWeight::SEMIBOLD).child(text.into())
    }

    pub(super) fn loading(&self) -> Div {
        row()
            .justify_center()
            .gap(px(8.))
            .py(px(32.))
            .child(Spinner::new().small())
            .child(self.note("Loading…"))
    }

    pub(super) fn section(&self, title: impl Into<SharedString>, rows: Vec<Div>) -> Div {
        let title = title.into();
        self.group()
            .when(!title.is_empty(), |col| {
                col.child(
                    self.heading(title.clone())
                        .id(title)
                        .role(gpui::Role::Heading),
                )
            })
            .child(self.card(rows))
    }

    pub(super) fn group(&self) -> Div {
        column().w_full().flex_none().gap(px(6.))
    }

    pub(super) fn card(&self, rows: Vec<Div>) -> Div {
        let theme = self.cx.theme();
        let count = rows.len();
        column()
            .w_full()
            .flex_none()
            .bg(theme.group_box)
            .overflow_hidden()
            .rounded(px(10.))
            .border_1()
            .border_color(theme.border)
            .px(px(12.))
            .children(rows.into_iter().enumerate().map(|(i, line)| {
                line.w_full()
                    .flex_none()
                    .py(px(9.))
                    .min_h(px(42.))
                    .when(i + 1 < count, |line| {
                        line.border_b_1().border_color(theme.border)
                    })
            }))
    }

    pub(super) fn pair(
        &self,
        title: impl Into<SharedString>,
        detail: impl Into<SharedString>,
    ) -> Div {
        let detail = detail.into();
        column()
            .min_w_0()
            .flex_1()
            .gap(px(2.))
            .child(div().truncate().child(title.into()))
            .when(!detail.is_empty(), |col| {
                col.child(self.note(detail).truncate())
            })
    }

    pub(super) fn line(
        &self,
        label: impl Into<SharedString>,
        value: impl Into<SharedString>,
    ) -> Div {
        row()
            .gap(px(12.))
            .child(div().flex_none().child(label.into()))
            .child(self.note(value).min_w_0().flex_1().text_right())
    }

    pub(super) fn link(
        &self,
        id: impl Into<SharedString>,
        label: impl Into<SharedString>,
        content: Div,
        action: impl Fn(&mut MachinesPane, &mut Context<MachinesPane>) + 'static,
    ) -> Div {
        let theme = self.cx.theme();
        div().child(
            row()
                .id(id.into())
                .role(gpui::Role::Button)
                .aria_label(label)
                .w_full()
                .gap(px(8.))
                .rounded(px(5.))
                .min_h(px(23.))
                .when(self.pane.write.is_none(), |link| {
                    link.focusable()
                        .tab_index(0)
                        .focus_visible(|s| s.bg(theme.list_hover))
                        .cursor_pointer()
                        .hover(|s| s.bg(theme.list_hover))
                        .on_click(self.cx.listener(move |pane, _, _, cx| action(pane, cx)))
                })
                .child(content.flex_1().min_w_0())
                .child(icon(IconName::ChevronRight, 14.).text_color(theme.muted_foreground)),
        )
    }

    pub(super) fn badge(&self, text: impl Into<SharedString>, connected: bool, busy: bool) -> Div {
        let theme = self.cx.theme();
        let color = if connected {
            theme.success
        } else {
            theme.muted_foreground
        };
        row()
            .gap(px(5.))
            .flex_none()
            .when(busy, |line| line.child(Spinner::new().xsmall()))
            .when(!busy, |line| {
                line.child(div().size(px(7.)).rounded_full().bg(color))
            })
            .child(self.note(text).whitespace_nowrap())
    }

    pub(super) fn sheet(&self, title: &str, body: Div, footer: Div) -> Div {
        let theme = self.cx.theme();
        column()
            .size_full()
            .flex_1()
            .min_h_0()
            .items_center()
            .justify_center()
            .px(px(14.))
            .pb(px(20.))
            .child(
                column()
                    .id("machine-dialog")
                    .role(gpui::Role::Dialog)
                    .aria_label(title.to_owned())
                    .w_full()
                    .max_w(px(460.))
                    .max_h_full()
                    .min_h_0()
                    .gap(px(20.))
                    .rounded(px(14.))
                    .border_1()
                    .border_color(theme.border)
                    .bg(theme.background)
                    .shadow_lg()
                    .p(px(24.))
                    .overflow_hidden()
                    .child(
                        self.heading(title.to_owned())
                            .id("machine-dialog-title")
                            .role(gpui::Role::Heading)
                            .flex_none()
                            .text_size(px(17.))
                            .line_height(px(22.)),
                    )
                    .child(
                        column()
                            .id("machine-sheet-body")
                            .track_scroll(&self.pane.scroll)
                            .overflow_y_scroll()
                            .min_h_0()
                            .gap(px(12.))
                            .child(body.flex_none())
                            .when_some(
                                self.pane.error.as_ref().or(self.pane.read_error.as_ref()),
                                |col, error| {
                                    col.child(
                                        self.warning(error.clone())
                                            .id("sheet-error")
                                            .role(gpui::Role::Alert),
                                    )
                                },
                            )
                            .when_some(self.pane.message.as_ref(), |col, message| {
                                col.child(
                                    self.note(message.clone())
                                        .id("sheet-message")
                                        .role(gpui::Role::Status),
                                )
                            }),
                    )
                    .child(footer),
            )
    }
}

pub(super) fn popup(mut menu: PopupMenu, items: &[MenuItem]) -> PopupMenu {
    for item in items {
        let action = item.action.clone();
        menu = menu.item(
            PopupMenuItem::new(item.title.clone())
                .when(item.dangerous, |i| i.danger())
                .on_click(move |_, _, cx| action(cx)),
        );
    }
    menu.scrollable(true).max_h(px(320.)).max_w(px(330.))
}
