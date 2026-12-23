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
    fn toolbar(&self, cx: &Context<Self>) -> impl IntoElement {
        let title = self
            .current()
            .map(|p| p.display_title())
            .unwrap_or(if self.bots_mode { "Bots" } else { "New chat" })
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
                if self.bots_mode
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
            .when(self.workspace().is_some(), |d| {
                d.child(
                    tool("tab", "New tab", IconName::Plus, cx).on_click(
                        cx.listener(|this, _, w, cx| this.perform(Command::NewTab, w, cx)),
                    ),
                )
                .child(
                    panel_toggle("inspector", "Toggle inspector", IconName::PanelRight, cx)
                        .on_click(cx.listener(|this, _, w, cx| {
                            this.perform(Command::ToggleInspector, w, cx)
                        })),
                )
            })
    }
}
impl Render for Desk {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let body = if let Some(tree) = self.layout().and_then(|l| l.active()) {
            self.tree(tree, cx)
        } else if self.bots_mode
            && let Some(bots) = &self.bots
        {
            bots.home.clone().into_any_element()
        } else {
            self.home.clone().into_any_element()
        };
        row()
            .id("desktop")
            .relative()
            .size_full()
            .track_focus(&self.focus)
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
                    .child(self.toolbar(cx))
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
                    ),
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
