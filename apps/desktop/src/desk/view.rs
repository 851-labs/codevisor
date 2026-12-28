#[cfg(feature = "voice")]
mod calls;
mod presentation;
use presentation::Toolbar;

use super::{Desk, commands::Command, panels::Side};
use crate::controls::{keyboard_button, panel_toggle, tool};
use desktop_ui::{column, row};
use gpui::{
    App, Context, DragMoveEvent, ExternalPaths, FontWeight, InputEvent, Window, WindowControlArea,
    div, prelude::*, px,
};
use gpui_component::ActiveTheme;
use gpui_kit_assets::IconName;

fn restore_pointer_on_file_drag(
    drag: &DragMoveEvent<ExternalPaths>,
    window: &mut Window,
    cx: &mut App,
) {
    if window.last_input_was_keyboard() {
        let movement = drag.event.clone();
        window.defer(cx, move |window, cx| {
            if window.last_input_was_keyboard()
                && cx.has_active_drag()
                && window.mouse_position() == movement.position
            {
                window.dispatch_event(movement.to_platform_input(), cx);
            }
        });
    }
}

impl Desk {
    pub(super) fn sidebar_toggle(&self, cx: &Context<Self>) -> impl IntoElement {
        panel_toggle(
            "sidebar-toggle",
            Side::Sidebar.action_title(self.panels.visible(Side::Sidebar, &self.state)),
            "sidebar.leading",
            IconName::PanelLeft,
            if self.docked_sidebar() {
                cx.theme().sidebar
            } else {
                cx.theme().background
            },
            cx,
        )
        .map(|d| keyboard_button(d, cx))
        .on_click(cx.listener(|this, _, w, cx| this.perform(Command::ToggleSidebar, w, cx)))
    }
    fn inspector_toggle(&self, cx: &Context<Self>) -> impl IntoElement {
        panel_toggle(
            "inspector",
            Side::Inspector.action_title(self.panels.visible(Side::Inspector, &self.state)),
            "sidebar.trailing",
            IconName::PanelRight,
            if self.docked_inspector() {
                cx.theme().sidebar
            } else {
                cx.theme().background
            },
            cx,
        )
        .map(|d| keyboard_button(d, cx))
        .on_click(cx.listener(|this, _, w, cx| this.perform(Command::ToggleInspector, w, cx)))
    }

    pub(super) fn inspector_header(
        &self,
        inspector: &super::inspect::Details,
        cx: &Context<Self>,
    ) -> impl IntoElement {
        let files = inspector.view.read(cx).tab() == desktop_inspector::InspectorTab::Files;
        row()
            .group("inspector-header")
            .h(px(crate::appearance::TITLEBAR_HEIGHT))
            .w_full()
            .px(px(7.))
            .flex_none()
            .window_control_area(WindowControlArea::Drag)
            .child(self.inspector_toggle(cx))
            .child(div().flex_1().h_full().map(desktop_ui::titlebar))
            .when(files, |bar| {
                bar.child(
                    self.file_search_button(cx)
                        .opacity(0.)
                        .group_hover("inspector-header", |style| style.opacity(1.)),
                )
            })
    }

    fn tab_button(&self, cx: &Context<Self>) -> impl IntoElement {
        tool("tab", "New tab", IconName::Plus, cx)
            .opacity(0.)
            .group_hover("workspace-toolbar", |style| style.opacity(1.))
            .map(|d| keyboard_button(d, cx))
            .map(desktop_ui::titlebar_control)
            .on_click(cx.listener(|this, _, w, cx| this.perform(Command::NewTab, w, cx)))
    }

    fn toolbar(
        &self,
        window: &Window,
        surface: Option<Toolbar>,
        cx: &mut Context<Self>,
    ) -> gpui::AnyElement {
        let header = match surface {
            Some(Toolbar::Browser(bar)) => return bar,
            Some(Toolbar::Thread(bar, height)) => Some((bar, height)),
            None => self.bot_header(cx).map(|header| (header, 74.)),
        };
        let page_button = self.bot_page_button(cx);
        let container_height = header
            .as_ref()
            .map_or(crate::appearance::TITLEBAR_HEIGHT, |(_, height)| *height);
        let header = header.map(|(header, _)| {
            self.place_bot_header(
                header,
                window,
                page_button.is_some(),
                container_height > crate::appearance::TITLEBAR_HEIGHT,
                cx,
            )
        });
        let (title, controls) = match (self.workspace(), self.current()) {
            (Some(ws), _) if ws.is_archived => (ws.name.clone(), None),
            (Some(ws), Some(p)) if self.layout().is_some_and(|l| l.is_floating(&p.id)) => {
                (ws.name.clone(), None)
            }
            (_, Some(p)) => match self.views.get(&p.id) {
                Some(super::panes::Content::File(_, view)) => {
                    view.update(cx, |file, cx| (file.title(), file.controls(cx)))
                }
                Some(super::panes::Content::Browser(_, view))
                    if p.provider_id.starts_with("plugin:") =>
                {
                    (
                        self.pane_title(p).to_owned(),
                        view.update(cx, |browser, cx| browser.plugin_controls(cx)),
                    )
                }
                _ => (self.pane_title(p).to_owned(), None),
            },
            _ if self.bots.is_some() => (String::new(), None),
            _ => (self.launcher_title().into(), None),
        };
        let action_gap = if controls.is_some() { 6. } else { 11. };
        row()
            .group("workspace-toolbar")
            .w_full()
            .relative()
            .h(px(container_height))
            .pb(px(container_height - crate::appearance::TITLEBAR_HEIGHT))
            .flex_none()
            .pl(px(if self.docked_sidebar() { 12. } else { 20. }))
            .pr(px(7.))
            .gap(px(action_gap))
            .map(desktop_ui::titlebar)
            .when(!self.docked_sidebar(), |d| {
                d.when(cfg!(target_os = "macos"), |d| d.pl(px(95.)))
                    .child(self.sidebar_toggle(cx))
            })
            .children(page_button)
            .when(self.docked_sidebar(), |bar| {
                bar.children(self.bots.as_ref().and_then(|bots| {
                    bots.sidebar
                        .update(cx, |sidebar, cx| sidebar.toolbar_search(cx))
                }))
            })
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .text_size(px(if controls.is_some() { 13. } else { 15. }))
                    .when(controls.is_none(), |title| title.pb(px(1.)))
                    .when(controls.is_some() && window.scale_factor() < 1.5, |title| {
                        title.pt(px(2.))
                    })
                    .when(self.archived(), |title| {
                        title.flex().flex_col().line_height(px(18.))
                    })
                    .when(
                        self.workspace().is_some() && controls.is_none() && !cx.theme().is_dark(),
                        |title| title.text_color(gpui::black().opacity(0.7)),
                    )
                    .font_weight(if controls.is_some() {
                        FontWeight::BOLD
                    } else {
                        FontWeight::SEMIBOLD
                    })
                    .when(!self.hides_bot_title(), |d| {
                        d.child(
                            div()
                                .truncate()
                                .when(controls.is_some(), |d| {
                                    let inset = if self.docked_sidebar() {
                                        8.5
                                    } else {
                                        19. - action_gap
                                    };
                                    d.ml(px(inset)).max_w(px(260.)).text_ellipsis_middle()
                                })
                                .child(title),
                        )
                    })
                    .when(self.archived(), |d| {
                        d.child(
                            div()
                                .text_color(desktop_ui::material::secondary(cx))
                                .text_size(px(12.))
                                .line_height(px(15.))
                                .font_weight(FontWeight::NORMAL)
                                .child("Archived"),
                        )
                    }),
            )
            .children(header)
            .when(
                self.bots.is_none()
                    && self.workspace().is_some()
                    && !self.docked_sidebar()
                    && !self.archived(),
                |d| d.child(self.tab_button(cx)),
            )
            .children(controls)
            .map(|d| {
                #[cfg(feature = "voice")]
                let d = d.children(self.bot_call_controls(cx));
                d
            })
            .when(
                !self.docked_inspector() && self.workspace().is_some() && !self.archived(),
                |d| d.child(self.inspector_toggle(cx)),
            )
            .into_any_element()
    }
}
impl Render for Desk {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let state = self.menu_state(cx);
        let context = state.key_context();
        let menu = state.render(window, cx);
        if !cx.has_active_drag() {
            self.split_drop = None;
        }
        self.finish_interrupted_drag(cx);
        let toolbar = self.present_panes(window, cx);
        let integrated = matches!(toolbar, Some(Toolbar::Browser(_)));
        let body = if self.archived() {
            self.archive_view(cx)
        } else if let Some(body) = self.workspace_body(cx) {
            body
        } else if let Some(bots) = &self.bots {
            bots.home.clone().into_any_element()
        } else {
            self.active_launcher().clone().into_any_element()
        };
        let content = row()
            .id("desktop")
            .relative()
            .size_full()
            .track_focus(&self.focus)
            .capture_any_mouse_down(cx.listener(|this, _, _, _| {
                this.browser_tabs.selected();
            }))
            .when(!self.modal_open(), |d| {
                d.key_context(context)
                    .on_action(cx.listener(
                        |this, action: &desktop_inspector::Document, window, cx| {
                            if !matches!(
                                action,
                                desktop_inspector::Document::Save
                                    | desktop_inspector::Document::GoToLine
                            ) || !this.dispatch_document(*action, window, cx)
                            {
                                cx.propagate();
                            }
                        },
                    ))
                    .on_action(cx.listener(|this, action: &Command, window, cx| {
                        if this.menu_state(cx).allows(*action) {
                            this.perform(*action, window, cx);
                        } else if !matches!(
                            action,
                            Command::Back | Command::Forward | Command::Reopen
                        ) {
                            cx.propagate();
                        }
                    }))
            })
            .capture_key_down(cx.listener(Self::key))
            .on_key_down(cx.listener(Self::agent_key))
            .bg(cx.theme().background)
            .text_color(cx.theme().foreground)
            .text_size(px(13.))
            .on_drag_move(restore_pointer_on_file_drag)
            .on_drag_move::<super::panels::Resize>(cx.listener(Self::resize_column))
            .when(self.docked_sidebar(), |d| {
                d.child(self.sidebar(Side::Sidebar.width(&self.state), window, cx))
            })
            .child(
                column()
                    .flex_1()
                    .min_w_0()
                    .h_full()
                    .relative()
                    .child(self.toolbar(window, toolbar, cx))
                    .when_some(
                        self.connecting_workspace().map(|s| s.row().title.clone()),
                        |d, title| {
                            d.child(
                                row()
                                    .px_3()
                                    .gap_2()
                                    .child(
                                        div()
                                            .flex_1()
                                            .truncate()
                                            .child(format!("Reconnecting to {title}…")),
                                    )
                                    .child(
                                        keyboard_button(
                                            tool(
                                                "cancel-workspace-connect",
                                                "Cancel",
                                                IconName::X,
                                                cx,
                                            ),
                                            cx,
                                        )
                                        .on_click(
                                            cx.listener(|this, _, _, cx| {
                                                this.cancel_workspace_connection(cx);
                                            }),
                                        ),
                                    ),
                            )
                        },
                    )
                    .when_some(self.workspace_notice(), |d, message| {
                        d.child(
                            row()
                                .px_3()
                                .gap_2()
                                .child(div().flex_1().text_color(cx.theme().danger).child(message))
                                .child(
                                    keyboard_button(
                                        tool(
                                            "dismiss-workspace-notice",
                                            "Dismiss",
                                            IconName::X,
                                            cx,
                                        ),
                                        cx,
                                    )
                                    .on_click(cx.listener(
                                        |this, _, _, cx| this.cancel_workspace_connection(cx),
                                    )),
                                ),
                        )
                    })
                    .when_some(
                        self.offline.clone().or_else(|| self.notice.clone()),
                        |d, msg| {
                            d.child(
                                row()
                                    .px_3()
                                    .gap_2()
                                    .child(div().flex_1().text_color(cx.theme().danger).child(msg))
                                    .child(
                                        keyboard_button(
                                            tool("retry", "Refresh", IconName::RefreshCw, cx),
                                            cx,
                                        )
                                        .on_click(
                                            cx.listener(|this, _, _, cx| {
                                                this.notice = None;
                                                this.refresh();
                                                cx.notify();
                                            }),
                                        ),
                                    ),
                            )
                        },
                    )
                    .child(
                        div()
                            .min_h_0()
                            .flex_1()
                            .w_full()
                            .overflow_hidden()
                            .child(body),
                    )
                    .when(integrated, |d| {
                        d.when(!self.docked_sidebar(), |d| {
                            let leading = if cfg!(target_os = "macos") { 95. } else { 12. };
                            d.child(
                                div()
                                    .absolute()
                                    .top(px(7.))
                                    .left(px(leading))
                                    .child(self.sidebar_toggle(cx)),
                            )
                        })
                        .child(
                            row()
                                .group("workspace-toolbar")
                                .absolute()
                                .top(px(7.))
                                .right(px(7.))
                                .gap(px(9.))
                                .when(self.bots.is_none() && !self.docked_sidebar(), |d| {
                                    d.child(self.tab_button(cx))
                                })
                                .when(!self.docked_inspector(), |r| {
                                    r.child(self.inspector_toggle(cx))
                                }),
                        )
                    }),
            )
            .when_some(
                self.inspector.as_ref().filter(|_| self.docked_inspector()),
                |d, i| {
                    d.child(self.inspector_panel(i, self.column_width(Side::Inspector, window), cx))
                        .child(self.resize_handle(Side::Inspector, window, cx))
                },
            )
            .when(self.docked_sidebar(), |d| {
                d.child(self.resize_handle(Side::Sidebar, window, cx))
            })
            .children(
                self.panels
                    .drawer
                    .and_then(|side| self.drawer(side, window, cx)),
            )
            .when_some(self.overlay.as_ref(), |d, o| {
                d.child(o.render(
                    window,
                    cx.listener(|this, _, w, cx| this.dismiss_overlay(w, cx)),
                    cx,
                ))
            });
        column()
            .size_full()
            .children(menu)
            .child(content.flex_1().min_h_0())
    }
}
