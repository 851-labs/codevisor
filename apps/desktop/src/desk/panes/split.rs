mod activity;

use super::{Desk, Pane};
use crate::layout::{Direction, LocalTab};
use desktop_core::{ConnectionId, navigation::Session};
use desktop_inspector::tool_icons::{self, ToolIcon};
use desktop_ui::{icon, row, system_icon};
use gpui::{
    Context, Div, FontWeight, Render, Role, Stateful, Subscription, WeakEntity, Window, div,
    prelude::*, px, relative,
};
use gpui_component::ActiveTheme;
use gpui_kit_assets::IconName;

impl Desk {
    pub(in crate::desk) fn pane_icon(
        &self,
        pane: &Pane,
        size: f32,
        cx: &gpui::App,
    ) -> gpui::AnyElement {
        self.pane_icon_with(pane, size, cx, |_, connection, id| {
            self.sidebar_desk(connection, cx)?.nav.session(id)
        })
    }

    pub(in crate::desk) fn pane_icon_with<'a>(
        &self,
        pane: &Pane,
        size: f32,
        cx: &gpui::App,
        lookup: impl FnOnce(&str, ConnectionId, &str) -> Option<&'a Session>,
    ) -> gpui::AnyElement {
        if let Some(status) = pane.terminal_agent_status() {
            return activity::indicator(status, "terminal", cx);
        }
        let chat = self.bot_pages.pane(&pane.id).unwrap_or(pane);
        let subagent = LocalTab::is_subagent(chat);
        let session_id = if subagent {
            self.state
                .local_tabs
                .iter()
                .find_map(|tab| tab.subagent_for(chat))
                .map(|agent| agent.parent.as_str())
        } else {
            chat.session_id()
        };
        if let Some(id) = session_id
            && let Some(client) = self.session_client(chat.resource_server_id.as_deref())
            && let Some(session) = lookup(
                chat.resource_server_id
                    .as_deref()
                    .unwrap_or(&self.machine.id),
                client.connection_id(),
                id,
            )
        {
            if subagent {
                return desktop_icons::harness(&session.harness_id, size).into_any_element();
            }
            return activity::chat(session, cx);
        }
        if subagent {
            return icon(IconName::Sparkles, size).into_any_element();
        }
        if pane.provider_id.starts_with("plugin:") || pane.provider_id == "plugin-app" {
            let Some((client, id)) = self.plugin_owner(pane) else {
                return icon(IconName::Puzzle, size).into_any_element();
            };
            let artwork = ToolIcon::mcp(&id, None);
            return tool_icons::view(&client, artwork.as_ref(), IconName::Puzzle, size)
                .into_any_element();
        }
        let page_icon = match self.views.get(&pane.id) {
            Some(super::Content::Browser(_, view)) => view.read(cx).favicon(cx),
            _ => self
                .browser_tabs
                .labels
                .icon(pane)
                .or_else(|| self.browser_tabs.icons.read(cx).icon(pane)),
        };
        if let Some(logo) = page_icon {
            return gpui::img(logo)
                .size(px(size.max(14.)))
                .flex_none()
                .into_any_element();
        }
        if matches!(pane.pane_type.as_str(), "file" | "markdown")
            && let Some(path) = pane
                .resource_id
                .as_deref()
                .filter(|path| !path.is_empty() && !path.ends_with(['/', '\\']))
        {
            let name = desktop_inspector::FilePane::file_name(path);
            return desktop_icons::file(&name, size, cx);
        }
        if pane.pane_type == "chat" && pane.resource_id.is_none() {
            return pane_glyph("bubble.and.pencil", IconName::MessageSquare, 13.);
        }
        let (name, fallback) = pane_symbol(&pane.pane_type);
        pane_glyph(name, fallback, size)
    }
}

fn pane_glyph(name: &'static str, fallback: IconName, size: f32) -> gpui::AnyElement {
    let side = size.round() as u8;
    system_icon(name, fallback, side)
        .points(side.min(13))
        .into_any_element()
}

fn pane_symbol(kind: &str) -> (&'static str, IconName) {
    match kind {
        "terminal" => ("terminal", IconName::SquareTerminal),
        "browser" => ("globe", IconName::Globe),
        "review" => ("plusminus", IconName::FileDiff),
        "file" | "markdown" => ("text.document", IconName::File),
        "chat" => ("text.bubble", IconName::MessageSquare),
        "screen-sharing" => ("display", IconName::Monitor),
        "simulator" => ("iphone", IconName::Smartphone),
        _ => ("square.dashed", IconName::PanelTop),
    }
}

#[derive(Clone)]
struct SplitDrag {
    owner: WeakEntity<Desk>,
    workspace: String,
    source: String,
    label: String,
}

struct SplitPreview {
    drag: SplitDrag,
    _cancel: Subscription,
}

impl Render for SplitPreview {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let glyph = self.drag.owner.upgrade().and_then(|owner| {
            let desk = owner.read(cx);
            let pane = desk.nav.pane(&self.drag.source)?;
            Some(desk.pane_icon(pane, 13., cx))
        });
        row()
            .gap(px(7.))
            .max_w(px(280.))
            .rounded(px(8.))
            .py(px(5.))
            .px(px(10.))
            .bg(cx.theme().background)
            .shadow_md()
            .text_size(px(12.))
            .children(glyph)
            .child(div().min_w_0().truncate().child(self.drag.label.clone()))
    }
}

fn preview(edge: Direction, cx: &Context<Desk>) -> Div {
    let color = cx.theme().ring;
    let region = div()
        .absolute()
        .rounded(px(6.))
        .bg(color.opacity(0.12))
        .border_1()
        .border_color(color.opacity(0.4));
    let half = relative(0.5);
    div().absolute().inset_0().m(px(2.)).child(match edge {
        Direction::Left => region.left_0().w(half).h_full(),
        Direction::Right => region.right_0().w(half).h_full(),
        Direction::Up => region.top_0().h(half).w_full(),
        Direction::Down => region.bottom_0().h(half).w_full(),
    })
}

impl Desk {
    fn split_icon(&self, pane: &Pane, cx: &gpui::App) -> gpui::AnyElement {
        let header = match pane.pane_type.as_str() {
            "file" | "markdown" => Some(("doc.richtext", IconName::FileText)),
            "browser" | "review" | "screen-sharing" | "simulator"
                if !pane.provider_id.starts_with("plugin:") =>
            {
                Some(pane_symbol(&pane.pane_type))
            }
            "terminal" if pane.terminal_agent_status().is_none() => Some(pane_symbol("terminal")),
            _ => None,
        };
        if let Some((symbol, fallback)) = header {
            return system_icon(symbol, fallback, 14)
                .points(11)
                .weight(FontWeight::MEDIUM)
                .into_any_element();
        }
        self.pane_icon(pane, 11., cx)
    }

    pub(super) fn split_header(
        &self,
        pane: &Pane,
        focused: bool,
        cx: &Context<Self>,
    ) -> impl IntoElement {
        let title = self.pane_title(pane).to_owned();
        let name = pane.id.clone();
        let activate = name.clone();
        let drag = SplitDrag {
            owner: cx.weak_entity(),
            workspace: pane.workspace_id.clone(),
            source: name.clone(),
            label: title.clone(),
        };
        row()
            .w_full()
            .flex_none()
            .h(px(28.))
            .px(px(8.))
            .gap(px(4.))
            .border_b_1()
            .border_color(cx.theme().border)
            .child(
                row()
                    .id(format!("focus-split-{name}"))
                    .role(Role::Button)
                    .aria_label(title.clone())
                    .flex_1()
                    .min_w_0()
                    .h_full()
                    .gap(px(7.))
                    .on_mouse_down(gpui::MouseButton::Left, |_, window, _| {
                        window.prevent_default()
                    })
                    .on_drag(drag, |drag, _, window, cx| {
                        let source = window.window_handle();
                        let cancel = cx.intercept_keystrokes(move |event, window, cx| {
                            if event.keystroke.key == "escape"
                                && source == window.window_handle()
                                && cx.stop_active_drag(window)
                            {
                                window.prevent_default();
                                cx.stop_propagation();
                            }
                        });
                        cx.new(|_| SplitPreview {
                            drag: drag.clone(),
                            _cancel: cancel,
                        })
                    })
                    .on_click(cx.listener(move |this, _, w, cx| {
                        if this.current().is_none_or(|pane| pane.id != activate) {
                            this.select_pane(&activate, w, cx);
                        } else {
                            this.focus_current(w, cx);
                        }
                    }))
                    .child(
                        row()
                            .w(px(18.))
                            .flex_none()
                            .justify_center()
                            .text_color(cx.theme().muted_foreground)
                            .child(self.split_icon(pane, cx)),
                    )
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .truncate()
                            .text_size(px(11.5))
                            .line_height(px(14.))
                            .font_weight(FontWeight::MEDIUM)
                            .text_color(if focused {
                                desktop_ui::material::label(cx)
                            } else {
                                cx.theme().muted_foreground
                            })
                            .child(title),
                    ),
            )
            .child(self.pane_actions(&name, cx))
    }

    fn accepts_split_drag(&self, drag: &SplitDrag, window: &Window, cx: &Context<Self>) -> bool {
        drag.owner == cx.weak_entity()
            && self.state.selected.as_ref() == Some(&drag.workspace)
            && !self.archived()
            && self.bot_pages.layout(&drag.workspace).is_none()
            && !window.has_active_prompt()
            && !self.modal_open()
            && self.context_menu.is_none()
            && self.panels.drawer.is_none()
    }

    pub(super) fn split_target(
        &self,
        element: Stateful<Div>,
        id: &str,
        cx: &Context<Self>,
    ) -> Stateful<Div> {
        let target = id.to_owned();
        let accept = target.clone();
        let highlight = self
            .split_drop
            .as_ref()
            .filter(|drop| drop.target == id && cx.has_active_drag());
        element
            .relative()
            .on_drag_move::<SplitDrag>(cx.listener(
                move |desk, e: &gpui::DragMoveEvent<SplitDrag>, window, cx| {
                    if !e.bounds.contains(&e.event.position) {
                        if desk
                            .split_drop
                            .as_ref()
                            .is_some_and(|drop| drop.target == target)
                        {
                            desk.split_drop = None;
                            cx.notify();
                        }
                        return;
                    }
                    let drag = e.drag(cx);
                    let delta = e.event.position - e.bounds.origin;
                    let point = [
                        delta.x / e.bounds.size.width,
                        delta.y / e.bounds.size.height,
                    ];
                    let next = desk
                        .layout()
                        .filter(|_| desk.accepts_split_drag(drag, window, cx))
                        .and_then(|layout| {
                            layout.split_drop(&drag.source, &target, desk.floats.area, point)
                        });
                    if desk.split_drop != next {
                        desk.split_drop = next;
                        cx.notify();
                    }
                },
            ))
            .when_some(highlight, |d, drop| d.child(preview(drop.edge, cx)))
            .on_drop(cx.listener(move |desk, drag: &SplitDrag, window, cx| {
                let Some(drop) = desk.split_drop.take() else {
                    return;
                };
                cx.notify();
                if drop.target != accept || !desk.accepts_split_drag(drag, window, cx) {
                    return;
                }
                if let Some(layout) = desk.state.layouts.get_mut(&drag.workspace)
                    && drop.apply(layout, &drag.source, desk.floats.area)
                {
                    desk.show(true, window, cx);
                    desk.save(cx);
                }
            }))
    }
}

#[cfg(test)]
mod symbol_tests {
    use super::*;

    #[test]
    fn pane_symbols_preserve_platform_fallbacks() {
        for (kind, name, fallback) in [
            ("browser", "globe", IconName::Globe),
            ("terminal", "terminal", IconName::SquareTerminal),
            ("review", "plusminus", IconName::FileDiff),
            ("chat", "text.bubble", IconName::MessageSquare),
            ("markdown", "text.document", IconName::File),
        ] {
            assert_eq!(pane_symbol(kind), (name, fallback));
        }
    }
}
