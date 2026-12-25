mod activity;

use super::{Desk, Pane};
use crate::layout::{Direction, LocalTab, floating::Size};
use desktop_core::{ConnectionId, navigation::Session};
use desktop_inspector::tool_icons::{self, ToolIcon};
use desktop_ui::{icon, row};
use gpui::{
    Context, Div, EntityId, FontWeight, Render, Role, Stateful, Window, div, prelude::*, px,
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
            _ => self.browser_tabs.labels.icon(pane),
        };
        if let Some(logo) = page_icon {
            return gpui::img(logo)
                .size(px(size))
                .flex_none()
                .into_any_element();
        }
        if matches!(pane.pane_type.as_str(), "file" | "markdown")
            && let Some(path) = pane
                .resource_id
                .as_deref()
                .filter(|path| !path.is_empty() && !path.ends_with(['/', '\\']))
        {
            return desktop_icons::file(&desktop_inspector::FilePane::file_name(path), size, cx);
        }
        let glyph = match pane.pane_type.as_str() {
            "terminal" => IconName::SquareTerminal,
            "browser" => IconName::Globe,
            "review" => IconName::FileDiff,
            "file" | "markdown" => IconName::File,
            "chat" => IconName::MessageSquare,
            "screen-sharing" => IconName::Monitor,
            "simulator" => IconName::Smartphone,
            _ => IconName::PanelTop,
        };
        icon(glyph, size).into_any_element()
    }
}

#[derive(Clone)]
struct SplitDrag {
    owner: EntityId,
    source: String,
    label: String,
}

impl Render for SplitDrag {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        div()
            .rounded(px(8.))
            .py(px(5.))
            .px(px(10.))
            .bg(cx.theme().background)
            .shadow_md()
            .text_size(px(12.))
            .child(self.label.clone())
    }
}

fn edge(x: f32, y: f32) -> Direction {
    if x.min(1. - x) < y.min(1. - y) {
        if x < 0.5 {
            Direction::Left
        } else {
            Direction::Right
        }
    } else if y < 0.5 {
        Direction::Up
    } else {
        Direction::Down
    }
}

impl Desk {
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
            owner: cx.entity_id(),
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
                    .on_drag(drag, |drag, _, _, cx| cx.new(|_| drag.clone()))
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
                            .child(self.pane_icon(pane, 12., cx)),
                    )
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .truncate()
                            .text_size(px(12.))
                            .font_weight(FontWeight::MEDIUM)
                            .when(!focused, |d| d.text_color(cx.theme().muted_foreground))
                            .child(title),
                    ),
            )
            .child(self.pane_actions(&name, cx))
    }

    pub(super) fn split_target(
        &self,
        element: Stateful<Div>,
        id: &str,
        cx: &Context<Self>,
    ) -> Stateful<Div> {
        let target = id.to_owned();
        let accept = target.clone();
        let owner = cx.entity_id();
        let highlight = self
            .split_drop
            .as_ref()
            .filter(|(leaf, _)| leaf == id && cx.has_active_drag());
        element
            .on_drag_move::<SplitDrag>(cx.listener(
                move |desk, e: &gpui::DragMoveEvent<SplitDrag>, _, cx| {
                    let drag = e.drag(cx);
                    if drag.owner != owner
                        || drag.source == target
                        || !e.bounds.contains(&e.event.position)
                    {
                        return;
                    }
                    let delta = e.event.position - e.bounds.origin;
                    let next = edge(
                        delta.x / e.bounds.size.width,
                        delta.y / e.bounds.size.height,
                    );
                    let area = Size {
                        width: e.bounds.size.width.into(),
                        height: e.bounds.size.height.into(),
                    };
                    if !next.can_split(area) {
                        if desk.split_drop.take().is_some() {
                            cx.notify();
                        }
                        return;
                    }
                    if desk
                        .split_drop
                        .as_ref()
                        .is_none_or(|(leaf, d)| leaf != &target || *d != next)
                    {
                        desk.split_drop = Some((target.clone(), next));
                        cx.notify();
                    }
                },
            ))
            .when_some(highlight, |d, (_, edge)| {
                let color = cx.theme().ring;
                match edge {
                    Direction::Left => d.border_l_2().border_color(color),
                    Direction::Right => d.border_r_2().border_color(color),
                    Direction::Up => d.border_t_2().border_color(color),
                    Direction::Down => d.border_b_2().border_color(color),
                }
            })
            .on_drop(cx.listener(move |desk, drag: &SplitDrag, window, cx| {
                let Some((target, direction)) = desk.split_drop.take() else {
                    return;
                };
                if owner != drag.owner || target != accept || drag.source == target {
                    return;
                }
                let Some(layout) = desk
                    .state
                    .selected
                    .as_ref()
                    .and_then(|id| desk.state.layouts.get_mut(id))
                else {
                    return;
                };
                if !layout
                    .active()
                    .is_some_and(|tree| tree.contains(&target) && tree.contains(&drag.source))
                {
                    return;
                }
                layout.group(&drag.source, &target, direction);
                desk.show(true, window, cx);
                desk.save(cx);
            }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_drop_chooses_the_nearest_edge_in_normalized_pane_coordinates() {
        assert_eq!(edge(0.1, 0.3), Direction::Left);
        assert_eq!(edge(0.8, 0.5), Direction::Right);
        assert_eq!(edge(0.7, 0.2), Direction::Up);
        assert_eq!(edge(0.85, 0.91), Direction::Down);
    }
}
