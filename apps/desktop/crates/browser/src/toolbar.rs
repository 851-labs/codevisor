use crate::{BrowserPane, Controls, commands::Command};
use desktop_ui::{column, icon, row};
use gpui::{Context, Div, IntoElement, MouseButton, Role, Stateful, div, prelude::*, px};
use gpui_component::{ActiveTheme, Sizable, input::Input, tooltip::Tooltip};
use gpui_kit_assets::IconName;

mod floating;
mod link;

pub use floating::FloatingControls;

impl BrowserPane {
    pub(super) fn toolbar(
        &self,
        controls: &Controls,
        titlebar: Option<crate::Titlebar>,
        cx: &mut Context<Self>,
    ) -> impl IntoElement {
        let border = cx.theme().border;
        let background = cx.theme().background;
        let capsule = |element: Div| {
            element
                .when(titlebar.is_some(), desktop_ui::titlebar_control)
                .h(px(32.))
                .rounded_full()
                .border_1()
                .border_color(border)
                .bg(background)
                .when(titlebar.is_none(), |d| d.shadow_sm())
        };
        let navigation = capsule(row())
            .when(titlebar.is_some(), |d| d.h(px(38.)).px(px(3.)))
            .flex_none()
            .child(self.back_button(cx))
            .when(titlebar.is_some(), |d| {
                d.child(div().h(px(21.)).w(px(1.)).bg(border))
            })
            .child(self.forward_button(cx));
        let location = capsule(row())
            .flex_1()
            .min_w_0()
            .max_w(px(720.))
            .when(controls.editing, |d| d.pl(px(14.)))
            .when(!controls.editing, |d| d.child(self.link_handle(cx)))
            .when(controls.editing, |d| d.border_color(cx.theme().ring))
            .child(Self::address_field(controls))
            .when(self.can_execute(Command::ZoomMenu), |d| {
                d.child(self.zoom_button(cx))
            })
            .child(self.reload_button(cx));

        row()
            .flex_none()
            .w_full()
            .gap(px(8.))
            .map(|d| match titlebar {
                Some(insets) => d
                    .h(px(52.))
                    .pl(px(7. + insets.leading))
                    .pr(px(insets.trailing.max(84. + insets.leading)))
                    .map(desktop_ui::titlebar),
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
                    .child(self.viewport_button(controls, cx))
                    .when_some(self.retention.result.as_ref(), |d, (message, _)| {
                        d.child(
                            row()
                                .id("unloaded-tabs")
                                .role(Role::Status)
                                .aria_label(message.clone())
                                .min_w_0()
                                .gap(px(5.))
                                .text_size(px(12.))
                                .text_color(cx.theme().muted_foreground)
                                .child(icon(IconName::MemoryStick, 14.))
                                .child(div().truncate().child(message.clone())),
                        )
                    })
                    .when(self.can_execute(Command::PictureInPicture), |d| {
                        d.child(self.pip_button(controls, cx))
                    })
                    .when(!controls.downloads.read(cx).is_empty(), |d| {
                        d.child(self.downloads_button(controls, cx))
                    }),
            )
            .when(titlebar.is_none(), |d| {
                d.child(self.tool("Find on page", IconName::Search, Command::Find, cx))
            })
    }

    fn back_button(&self, cx: &mut Context<Self>) -> Stateful<Div> {
        self.tool("Back", IconName::ChevronLeft, Command::Back, cx)
    }

    fn forward_button(&self, cx: &mut Context<Self>) -> Stateful<Div> {
        self.tool("Forward", IconName::ChevronRight, Command::Forward, cx)
    }

    fn address_field(controls: &Controls) -> Div {
        div().flex_1().min_w_0().overflow_hidden().child(
            Self::input(&controls.address).when(!controls.editing, |field| {
                field.text_align(gpui::TextAlign::Center)
            }),
        )
    }

    fn reload_button(&self, cx: &mut Context<Self>) -> Stateful<Div> {
        if self.can_execute(Command::Stop) {
            self.tool("Stop", IconName::X, Command::Stop, cx)
        } else {
            self.tool("Reload", IconName::RotateCw, Command::Reload, cx)
        }
    }

    fn zoom_button(&self, cx: &mut Context<Self>) -> Stateful<Div> {
        let icon = if self.page.zoom < crate::navigation::DEFAULT_ZOOM {
            IconName::ZoomOut
        } else {
            IconName::ZoomIn
        };
        self.tool("Zoom", icon, Command::ZoomMenu, cx)
    }

    fn viewport_button(&self, controls: &Controls, cx: &mut Context<Self>) -> Stateful<Div> {
        let active = controls.viewport.is_some();
        let label = if active {
            "Exit Responsive View"
        } else {
            "Responsive View"
        };
        self.tool(label, IconName::MonitorSmartphone, Command::Viewport, cx)
            .when(active, |d| {
                d.bg(cx.theme().accent)
                    .text_color(cx.theme().accent_foreground)
            })
    }

    fn pip_button(&self, controls: &Controls, cx: &mut Context<Self>) -> Stateful<Div> {
        let (label, glyph) = if controls.document.media.pip {
            ("Return video to page", IconName::Maximize2)
        } else {
            (
                "Play video in picture in picture",
                IconName::PictureInPicture2,
            )
        };
        self.tool(label, glyph, Command::PictureInPicture, cx)
    }

    pub(super) fn find_bar(&self, c: &Controls, cx: &mut Context<Self>) -> impl IntoElement {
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
                        self.tool(
                            "Previous match (⇧↩)",
                            IconName::ChevronUp,
                            Command::Previous,
                            cx,
                        )
                        .size(px(26.)),
                    )
                    .child(
                        self.tool("Next match (↩)", IconName::ChevronDown, Command::Next, cx)
                            .size(px(26.)),
                    ),
            )
            .child(
                self.tool("Close find (Esc)", IconName::X, Command::CloseFind, cx)
                    .size(px(26.)),
            )
    }

    pub(super) fn zoom_bar(&self, cx: &mut Context<Self>) -> impl IntoElement {
        row()
            .id("browser-zoom")
            .occlude()
            .on_hover(cx.listener(|pane, hovering: &bool, _, cx| pane.hover_zoom(*hovering, cx)))
            .on_mouse_down_out(cx.listener(|pane, _, _, cx| pane.dismiss_zoom(cx)))
            .flex_none()
            .h(px(36.))
            .p(px(3.))
            .rounded_full()
            .border_1()
            .border_color(cx.theme().border)
            .bg(cx.theme().background)
            .shadow_md()
            .child(
                self.tool("Zoom out", IconName::Minus, Command::ZoomOut, cx)
                    .w(px(30.)),
            )
            .child(
                self.button("Reset zoom", Command::ZoomReset, cx)
                    .aria_label(format!("Zoom {}%, reset zoom", self.page.zoom))
                    .w(px(50.))
                    .font_weight(gpui::FontWeight::MEDIUM)
                    .child(format!("{}%", self.page.zoom)),
            )
            .child(
                self.tool("Zoom in", IconName::Plus, Command::ZoomIn, cx)
                    .w(px(30.)),
            )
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
                icon(IconName::Search, 16.).into_any_element()
            } else if let Some(image) = crate::location::document(&item.value)
                .and_then(|page| c.history.read(cx).icons.image(&page))
            {
                gpui::img(image)
                    .size(px(16.))
                    .flex_none()
                    .into_any_element()
            } else {
                icon(IconName::Globe, 16.).into_any_element()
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
                    .child(glyph)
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
        &self,
        label: &'static str,
        glyph: IconName,
        command: Command,
        cx: &mut Context<Self>,
    ) -> Stateful<Div> {
        self.button(label, command, cx).child(icon(glyph, 15.))
    }

    pub(crate) fn button(
        &self,
        label: &'static str,
        command: Command,
        cx: &mut Context<Self>,
    ) -> Stateful<Div> {
        let enabled = self.can_execute(command);
        let hover = cx.theme().foreground.opacity(0.08);
        let help: gpui::SharedString = match command {
            Command::ZoomMenu => format!("Zoom: {}%", self.page.zoom).into(),
            Command::ZoomIn if cfg!(target_os = "macos") => "Zoom In (⌘+)".into(),
            Command::ZoomOut if cfg!(target_os = "macos") => "Zoom Out (⌘−)".into(),
            Command::ZoomReset if cfg!(target_os = "macos") => "Reset Zoom (⌘0)".into(),
            Command::ZoomIn => "Zoom In (Ctrl +)".into(),
            Command::ZoomOut => "Zoom Out (Ctrl −)".into(),
            Command::ZoomReset => "Reset Zoom (Ctrl 0)".into(),
            _ => label.into(),
        };
        row()
            .id(label)
            .map(desktop_ui::titlebar_control)
            .role(Role::Button)
            .aria_label(help.clone())
            .justify_center()
            .flex_none()
            .w(px(33.))
            .h(px(30.))
            .rounded_full()
            .tooltip(move |window, cx| Tooltip::new(help.clone()).build(window, cx))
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
