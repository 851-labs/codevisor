use super::{Desk, commands::Command};
use crate::controls::{panel_toggle, tool};
use desktop_ui::{column, row};
use gpui::{Context, FontWeight, Window, WindowControlArea, div, prelude::*, px};
use gpui_component::ActiveTheme;
use gpui_kit_assets::IconName;
impl Desk {
    pub(super) fn sidebar_toggle(&self, cx: &Context<Self>) -> impl IntoElement {
        panel_toggle("sidebar-toggle", "Toggle sidebar", IconName::PanelLeft, cx)
            .on_click(cx.listener(|this, _, w, cx| this.perform(Command::ToggleSidebar, w, cx)))
    }
    fn inspector_toggle(&self, cx: &Context<Self>) -> impl IntoElement {
        panel_toggle("inspector", "Toggle inspector", IconName::PanelRight, cx)
            .on_click(cx.listener(|this, _, w, cx| this.perform(Command::ToggleInspector, w, cx)))
    }

    fn tab_button(&self, cx: &Context<Self>) -> impl IntoElement {
        tool("tab", "New tab", IconName::Plus, cx)
            .on_click(cx.listener(|this, _, w, cx| this.perform(Command::NewTab, w, cx)))
    }

    fn present_browsers(&self, cx: &mut Context<Self>) -> Option<gpui::AnyElement> {
        if self.archived() {
            return None;
        }
        let layout = self.layout()?;
        let mut ids = Vec::new();
        layout.active()?.leaves(&mut ids);
        let mut toolbar = None;
        for id in ids {
            let Some(super::panes::Content::Browser(_, view)) = self.views.get(id) else {
                continue;
            };
            let insets = (id == layout.focus).then_some(desktop_browser::Titlebar {
                leading: if self.state.sidebar {
                    0.
                } else if cfg!(target_os = "macos") {
                    134.
                } else {
                    50.
                },
                trailing: if self.state.sidebar { 52. } else { 87. },
            });
            if let Some(bar) = view.update(cx, |browser, cx| {
                browser.present(
                    insets,
                    self.modal_open()
                        || self.pane_menu_open
                        || self.sidebar_menu.is_some()
                        || (self.split_drop.is_some() && cx.has_active_drag()),
                    cx,
                )
            }) {
                toolbar = Some(bar);
            }
        }
        toolbar
    }

    fn toolbar(&self, cx: &Context<Self>) -> impl IntoElement {
        let title = self
            .workspace()
            .filter(|ws| ws.is_archived)
            .map(|ws| ws.name.as_str())
            .or_else(|| {
                self.current().map(|p| match p.pane_type.as_str() {
                    "browser" | "file" | "review" => "",
                    _ => self.pane_title(p),
                })
            })
            .unwrap_or(if self.bots.is_some() {
                "Bots"
            } else {
                "New chat"
            })
            .to_owned();
        row()
            .w_full()
            .h(px(52.))
            .flex_none()
            .pl(px(12.))
            .pr(px(7.))
            .gap(px(9.))
            .window_control_area(WindowControlArea::Drag)
            .when(!self.state.sidebar, |d| {
                d.when(cfg!(target_os = "macos"), |d| d.pl(px(95.)))
                    .child(self.sidebar_toggle(cx))
            })
            .child(
                div()
                    .flex_1()
                    .truncate()
                    .text_size(px(15.))
                    .font_weight(FontWeight::SEMIBOLD)
                    .child(title),
            )
            .map(|d| {
                #[cfg(feature = "voice")]
                if self.bots.is_some()
                    && let Some(ws) = self.workspace()
                    && let Some(session) = self.nav.main_session(ws)
                    && self.nav.project(&ws.project_id).is_some_and(|p| p.is_bot)
                {
                    let target = desktop_voice::CallTarget {
                        server_id: self.machine.id.clone(),
                        session_id: session.id.clone(),
                        name: ws.name.clone(),
                        is_archived: ws.is_archived,
                    };
                    return d
                        .children(desktop_voice::toolbar(
                            &self.calls,
                            self.client.clone(),
                            target,
                            self.voice_enabled,
                            cx,
                        ))
                        .children(desktop_voice::banner(&self.calls, &session.id, cx));
                }
                d
            })
            .when(
                self.workspace().is_some() && !self.state.sidebar && !self.archived(),
                |d| d.child(self.tab_button(cx)),
            )
            .when(self.archived(), |d| {
                d.child(
                    crate::controls::pill("restore-workspace", "Restore workspace", cx)
                        .child("Restore workspace")
                        .on_click(cx.listener(|this, _, w, cx| {
                            if let Some(ws) = this.workspace().filter(|ws| ws.is_archived) {
                                this.change_archive(ws.id.clone(), false, w, cx);
                            }
                        })),
                )
            })
            .when(self.workspace().is_some() && !self.archived(), |d| {
                d.child(self.inspector_toggle(cx))
            })
    }
}
impl Render for Desk {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if !cx.has_active_drag() {
            self.split_drop = None;
        }
        let browser_bar = self.present_browsers(cx);
        let integrated = browser_bar.is_some();
        let body = if self.archived() {
            self.archive_view(cx)
        } else if let Some(tree) = self.layout().and_then(|l| l.active()) {
            self.tree(tree, cx)
        } else if let Some(bots) = &self.bots {
            bots.home.clone().into_any_element()
        } else {
            self.home.clone().into_any_element()
        };
        row()
            .id("desktop")
            .relative()
            .size_full()
            .track_focus(&self.focus)
            .when(self.overlay.is_none(), |d| {
                d.key_context("Desktop").on_action(cx.listener(
                    |this, action: &Command, window, cx| this.perform(*action, window, cx),
                ))
            })
            .capture_key_down(cx.listener(Self::key))
            .bg(cx.theme().background)
            .text_color(cx.theme().foreground)
            .text_size(px(13.))
            .when(self.state.sidebar, |d| d.child(self.sidebar(cx)))
            .child(
                column()
                    .flex_1()
                    .min_w_0()
                    .h_full()
                    .relative()
                    .map(|d| match browser_bar {
                        Some(bar) => d.child(bar),
                        None => d.child(self.toolbar(cx)),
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
                                        tool("retry", "Refresh", IconName::RefreshCw, cx).on_click(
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
                        d.when(!self.state.sidebar, |d| {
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
                                .absolute()
                                .top(px(7.))
                                .right(px(7.))
                                .gap(px(9.))
                                .when(!self.state.sidebar, |d| d.child(self.tab_button(cx)))
                                .child(self.inspector_toggle(cx)),
                        )
                    }),
            )
            .when_some(self.inspector.as_ref(), |d, i| {
                d.child(
                    column()
                        .h_full()
                        .w(px(self.state.inspector_width))
                        .flex_none()
                        .border_l_1()
                        .border_color(cx.theme().border)
                        .child(i.view.clone()),
                )
            })
            .when_some(self.overlay.as_ref(), |d, o| {
                d.child(o.render(cx, cx.listener(|this, _, w, cx| this.dismiss(w, cx))))
            })
    }
}
