mod activity;
mod mirror;
mod projection;
#[cfg(test)]
mod tests;

use crate::{TranscriptPane, render::chevron, rows::Row, tool::Tool};
pub(crate) use activity::{ActiveAgents, Waiting};
use desktop_core::Client;
use desktop_ui::{icon, row};
use gpui::{AnyElement, Context, Role, Window, div, prelude::*, px};
use gpui_component::{
    ActiveTheme, Sizable,
    menu::{ContextMenuExt, PopupMenuItem},
    spinner::Spinner,
};
use gpui_kit_assets::IconName;
pub(crate) use mirror::{Availability, Mirror, Update};

pub(crate) fn includes(payload: &serde_json::Value) -> bool {
    match payload["sessionUpdate"].as_str() {
        Some("tool_call" | "tool_call_update") => true,
        Some("agent_message_patch" | "agent_thought_chunk") => {
            payload["parentToolCallId"].is_string()
        }
        _ => false,
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenSubagent {
    pub tool_call_id: String,
    pub task_id: Option<String>,
    pub title: String,
    pub new_tab: bool,
}

impl OpenSubagent {
    fn destinations(&self) -> [(&'static str, IconName, Self); 2] {
        [
            ("Open in Split View", IconName::Columns2, false),
            ("Open in New Tab", IconName::SquarePlus, true),
        ]
        .map(|(label, icon, new_tab)| {
            (
                label,
                icon,
                Self {
                    new_tab,
                    ..self.clone()
                },
            )
        })
    }
}

impl TranscriptPane {
    pub fn new_subagent(
        client: Client,
        parent_session: String,
        projection: OpenSubagent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        Self::open(
            client,
            parent_session,
            crate::feed::Source::Subagent(projection),
            window,
            cx,
        )
    }

    pub(crate) fn subagent_header(
        &self,
        message: &Row,
        tool: &Tool,
        agent: OpenSubagent,
        expanded: Option<bool>,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let live = (message.turn.item.is_generating && !tool.settled())
            || self
                .history
                .agent_running(&agent.tool_call_id, agent.task_id.as_deref());
        let color = cx.theme().foreground;
        let chip = self.agent_chip(agent, live, &tool.status, 0, cx);
        row()
            .min_w_0()
            .gap(px(4.))
            .text_color(cx.theme().muted_foreground)
            .child(chip)
            .when_some(expanded, |header, expanded| {
                let id = message.id.clone();
                header.child(
                    row()
                        .id("subagent-details")
                        .role(Role::Button)
                        .aria_label("Subagent details")
                        .aria_expanded(expanded)
                        .size(px(22.))
                        .justify_center()
                        .rounded_full()
                        .cursor_pointer()
                        .hover(|s| s.bg(color.opacity(0.09)))
                        .child(chevron(expanded))
                        .on_click(cx.listener(move |pane, _, _, cx| pane.toggle(&id, cx))),
                )
            })
            .into_any_element()
    }

    fn agent_chip(
        &self,
        agent: OpenSubagent,
        live: bool,
        status: &str,
        index: usize,
        cx: &Context<Self>,
    ) -> AnyElement {
        let color = cx.theme().foreground;
        let owner = cx.weak_entity();
        let click = agent.clone();

        row()
            .id(("open-subagent", index))
            .role(Role::Button)
            .aria_label(format!("Open subagent {}", agent.title))
            .cursor_pointer()
            .min_w_0()
            .gap(px(6.))
            .px(px(8.))
            .py(px(3.))
            .rounded_full()
            .bg(color.opacity(0.045))
            .border_1()
            .border_color(color.opacity(0.08))
            .hover(|style| style.bg(color.opacity(0.09)))
            .when(live, |chip| chip.child(Spinner::new().xsmall()))
            .when(!live, |chip| chip.child(icon(IconName::Bot, 12.)))
            .child(div().min_w_0().truncate().child(agent.title.clone()))
            .when(status == "failed", |chip| {
                chip.child(icon(IconName::CircleX, 12.).text_color(cx.theme().danger))
            })
            .when(status == "cancelled", |chip| {
                chip.child(icon(IconName::CircleMinus, 12.))
            })
            .on_click(cx.listener(move |_, _, _, cx| {
                cx.stop_propagation();
                cx.emit(click.clone());
            }))
            .context_menu(move |menu, _, _| {
                agent
                    .destinations()
                    .into_iter()
                    .fold(menu, |menu, (label, icon, event)| {
                        let owner = owner.clone();
                        menu.item(
                            PopupMenuItem::new(label)
                                .icon(icon)
                                .on_click(move |_, _, cx| {
                                    let _ = owner.update(cx, |_, cx| cx.emit(event.clone()));
                                }),
                        )
                    })
            })
            .into_any_element()
    }

    pub(crate) fn waiting_line(&self, waiting: &Waiting, cx: &Context<Self>) -> AnyElement {
        row()
            .min_w_0()
            .gap(px(5.))
            .flex_wrap()
            .text_color(cx.theme().muted_foreground)
            .children(waiting.agents.iter().enumerate().map(|(i, agent)| {
                self.agent_chip(
                    agent.clone(),
                    self.history
                        .agent_running(&agent.tool_call_id, agent.task_id.as_deref()),
                    "",
                    i,
                    cx,
                )
            }))
            .when_some(waiting.label.as_ref(), |line, label| {
                line.child(Spinner::new().xsmall())
                    .child(div().min_w_0().truncate().child(label.clone()))
            })
            .into_any_element()
    }
}
