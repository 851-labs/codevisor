use crate::{BrowserPane, Controls, commands::Command};
use desktop_ui::{column, icon, row};
use gpui::{Context, Div, IntoElement, MouseButton, Role, Stateful, div, prelude::*, px};
use gpui_component::{ActiveTheme, Sizable, input::Input, tooltip::Tooltip};
use gpui_kit_assets::IconName;

impl BrowserPane {
    pub(super) fn toolbar(
        &self,
        controls: &Controls,
        titlebar: Option<crate::Titlebar>,
        cx: &mut Context<Self>,
    ) -> impl IntoElement {
        let (label, glyph, command) = if self.page.loading {
            ("Stop", IconName::X, Command::Stop)
        } else {
            ("Reload", IconName::RotateCw, Command::Reload)
        };
        let border = cx.theme().border;
        let background = cx.theme().background;
        let capsule = |element: Div| {
            element
                .h(px(if titlebar.is_some() { 34. } else { 32. }))
                .rounded_full()
                .border_1()
                .border_color(border)
                .bg(background)
                .when(titlebar.is_none(), |d| d.shadow_sm())
        };
        let navigation = capsule(row())
            .when(titlebar.is_some(), |d| d.h(px(38.)).px(px(3.)))
            .flex_none()
            .child(Self::tool(
                "Back",
                IconName::ChevronLeft,
                Command::Back,
                self.page.back,
                cx,
            ))
            .when(titlebar.is_some(), |d| {
                d.child(div().h(px(21.)).w(px(1.)).bg(border))
            })
            .child(Self::tool(
                "Forward",
                IconName::ChevronRight,
                Command::Forward,
                self.page.forward,
                cx,
            ));
        let location = capsule(row())
            .flex_1()
            .min_w_0()
            .max_w(px(if titlebar.is_some() { 600. } else { 720. }))
            .pl(px(if controls.editing { 14. } else { 33. }))
            .when(controls.editing, |d| d.border_color(cx.theme().ring))
            .child(div().flex_1().min_w_0().overflow_hidden().child(
                Self::input(&controls.address).when(!controls.editing, |field| {
                    field.text_align(gpui::TextAlign::Center)
                }),
            ))
            .when(self.page.zoom != 100, |d| {
                let icon = if self.page.zoom < 100 {
                    IconName::ZoomOut
                } else {
                    IconName::ZoomIn
                };
                d.child(Self::tool("Zoom", icon, Command::ZoomMenu, true, cx))
            })
            .child(Self::tool(label, glyph, command, true, cx));

        row()
            .flex_none()
            .w_full()
            .gap(px(8.))
            .map(|d| match titlebar {
                Some(insets) => d
                    .h(px(52.))
                    .pl(px(7. + insets.leading))
                    .pr(px(insets.trailing.max(84. + insets.leading)))
                    .window_control_area(gpui::WindowControlArea::Drag),
                None => d
                    .h(px(44.))
                    .px(px(10.))
                    .border_b_1()
                    .border_color(cx.theme().border),
            })
            .bg(cx.theme().background)
            .child(navigation)
            .child(
                row()
                    .flex_1()
                    .min_w_0()
                    .justify_center()
                    .gap(px(8.))
                    .child(location)
                    .when(!controls.downloads.read(cx).is_empty(), |d| {
                        d.child(self.downloads_button(controls, cx))
                    }),
            )
            .when(titlebar.is_none(), |d| {
                d.child(Self::tool(
                    "Find on page",
                    IconName::Search,
                    Command::Find,
                    true,
                    cx,
                ))
            })
    }

    pub(super) fn find_bar(&self, c: &Controls, cx: &mut Context<Self>) -> impl IntoElement {
        let matched = c.find.count > 0;
        row()
            .id("browser-find")
            .occlude()
            .w(px(340.))
            .max_w_full()
            .h(px(36.))
            .pl(px(12.))
            .pr(px(4.))
            .gap(px(6.))
            .rounded_full()
            .border_1()
            .border_color(cx.theme().border)
            .bg(cx.theme().background)
            .shadow_md()
            .text_color(cx.theme().muted_foreground)
            .child(icon(IconName::Search, 13.))
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .overflow_hidden()
                    .child(Self::input(&c.find_input)),
            )
            .when_some(c.find.status(), |d, status| {
                d.child(div().flex_none().text_size(px(12.)).child(status))
            })
            .child(
                row()
                    .flex_none()
                    .child(
                        Self::tool(
                            "Previous match (⇧↩)",
                            IconName::ChevronUp,
                            Command::Previous,
                            matched,
                            cx,
                        )
                        .size(px(26.)),
                    )
                    .child(
                        Self::tool(
                            "Next match (↩)",
                            IconName::ChevronDown,
                            Command::Next,
                            matched,
                            cx,
                        )
                        .size(px(26.)),
                    ),
            )
            .child(
                Self::tool(
                    "Close find (Esc)",
                    IconName::X,
                    Command::CloseFind,
                    true,
                    cx,
                )
                .size(px(26.)),
            )
    }

    pub(super) fn zoom_bar(&self, cx: &mut Context<Self>) -> impl IntoElement {
        row()
            .id("browser-zoom")
            .occlude()
            .flex_none()
            .h(px(36.))
            .p(px(3.))
            .rounded_full()
            .border_1()
            .border_color(cx.theme().border)
            .bg(cx.theme().background)
            .shadow_md()
            .child(Self::tool(
                "Zoom out",
                IconName::Minus,
                Command::ZoomOut,
                self.page.zoom_target(-1).is_some(),
                cx,
            ))
            .child(
                Self::button("Reset zoom", Command::ZoomReset, true, cx)
                    .w(px(50.))
                    .child(format!("{}%", self.page.zoom)),
            )
            .child(Self::tool(
                "Zoom in",
                IconName::Plus,
                Command::ZoomIn,
                self.page.zoom_target(1).is_some(),
                cx,
            ))
    }

    pub(super) fn completions(&self, c: &Controls, cx: &mut Context<Self>) -> impl IntoElement {
        let first_search = c.suggestions.items.iter().position(|s| s.search);
        let mut list = column()
            .id("browser-results")
            .track_scroll(&c.results_scroll)
            .occlude()
            .w_full()
            .max_w(px(720.))
            .p(px(8.))
            .gap(px(3.))
            .max_h(px(440.))
            .overflow_y_scroll()
            .bg(cx.theme().background)
            .border_1()
            .border_color(cx.theme().border)
            .rounded(px(18.))
            .shadow_lg();
        for (index, item) in c.suggestions.items.iter().enumerate() {
            if first_search == Some(index) {
                list = list.child(
                    div()
                        .px(px(12.))
                        .pt(px(10.))
                        .pb(px(4.))
                        .text_size(px(12.))
                        .text_color(cx.theme().muted_foreground)
                        .child("Google Suggestions"),
                );
            }
            let glyph = if item.search {
                IconName::Search
            } else {
                IconName::Globe
            };
            let value = item.value.clone();
            let selected = c.suggestions.selected == Some(index);
            let text = column()
                .min_w_0()
                .gap(px(2.))
                .child(div().truncate().child(item.title.clone()))
                .when(!item.search, |d| {
                    d.child(
                        div()
                            .truncate()
                            .opacity(0.7)
                            .text_size(px(12.))
                            .child(value.clone()),
                    )
                });
            list = list.child(
                row()
                    .id(("browser-completion", index))
                    .role(Role::Button)
                    .aria_selected(selected)
                    .cursor_pointer()
                    .w_full()
                    .flex_none()
                    .gap(px(12.))
                    .px(px(12.))
                    .py(px(10.))
                    .rounded(px(10.))
                    .when(selected, |d| {
                        d.bg(cx.theme().primary)
                            .text_color(cx.theme().primary_foreground)
                    })
                    .when(!selected, |d| d.hover(|d| d.bg(cx.theme().muted)))
                    .on_mouse_down(
                        MouseButton::Left,
                        cx.listener(move |pane, _, window, cx| {
                            window.prevent_default();
                            pane.submit(&value, window, cx);
                            cx.stop_propagation();
                        }),
                    )
                    .child(icon(glyph, 16.))
                    .child(text),
            );
        }
        list
    }

    fn input(field: &gpui::Entity<gpui_component::input::InputState>) -> Input {
        Input::new(field)
            .small()
            .appearance(false)
            .bordered(false)
            .focus_bordered(false)
            .h(px(26.))
    }

    fn tool(
        label: &'static str,
        glyph: IconName,
        command: Command,
        enabled: bool,
        cx: &mut Context<Self>,
    ) -> Stateful<Div> {
        Self::button(label, command, enabled, cx).child(icon(glyph, 15.))
    }

    pub(crate) fn button(
        label: &'static str,
        command: Command,
        enabled: bool,
        cx: &mut Context<Self>,
    ) -> Stateful<Div> {
        let hover = cx.theme().foreground.opacity(0.08);
        row()
            .id(label)
            .role(Role::Button)
            .aria_label(label)
            .justify_center()
            .flex_none()
            .w(px(33.))
            .h(px(30.))
            .rounded_full()
            .tooltip(move |window, cx| Tooltip::new(label).build(window, cx))
            .when(!enabled, |d| d.opacity(0.35))
            .when(enabled, |d| {
                d.cursor_pointer()
                    .hover(|d| d.bg(hover))
                    .on_mouse_down(MouseButton::Left, |_, window, _| window.prevent_default())
                    .on_click(
                        cx.listener(move |pane, _, window, cx| pane.command(command, window, cx)),
                    )
            })
    }
}
