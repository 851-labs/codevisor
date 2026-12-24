use super::{Agent, AgentHost, Agents, Badge, Inspector, InspectorEvent, Mark, Route, Target};
use desktop_ui::{column, icon, muted, row};
use gpui::{prelude::*, *};
use gpui_component::{
    ActiveTheme, Sizable, menu::ContextMenuExt, spinner::Spinner, tooltip::Tooltip,
};
use gpui_kit_assets::IconName as I;
use std::{rc::Rc, time::Duration};

impl Inspector {
    pub(in crate::sidebar) fn agents(&self, cards: &mut Vec<Div>, cx: &Context<Self>) {
        if let Some(parent) = &self.agents.parent {
            cards.push(self.full_width_card("Parent", [self.agent_row(parent, cx)], cx));
        }
        if !self.agents.children.is_empty() {
            let children = self
                .agents
                .children
                .iter()
                .map(|agent| self.agent_row(agent, cx));
            cards.push(self.full_width_card("Children", children, cx));
        }
    }

    fn agent_row(&self, agent: &Agent, cx: &Context<Self>) -> AnyElement {
        let machine = if self.clients.split() {
            Some(agent.route.server.as_str())
        } else {
            self.data.machine.as_ref().map(|m| m.name.as_str())
        };
        agent.row(&self.agents, machine, cx)
    }
}

impl Route {
    fn open<T: AgentHost>(self: &Rc<Self>, host: &mut T, cx: &mut Context<T>) {
        if host.agents_mut().current(self).is_none() {
            return;
        }
        host.dismiss(cx);
        host.dispatch(self, InspectorEvent::OpenSession(self.id.clone()), cx);
    }
}

impl Agent {
    pub(super) fn row<T: AgentHost>(
        &self,
        agents: &Agents,
        machine: Option<&str>,
        cx: &Context<T>,
    ) -> AnyElement {
        let title = if self.title.is_empty() {
            "Workspace"
        } else {
            self.title.as_str()
        };
        let tip = title.to_owned();
        let description = [Some(self.subtitle.as_str()), machine]
            .into_iter()
            .flatten()
            .filter(|part| !part.is_empty())
            .collect::<Vec<_>>()
            .join(", ");
        let route = self.route.clone();
        let pending = agents
            .pending
            .as_ref()
            .is_some_and(|active| Rc::ptr_eq(active, &route));
        let row = row()
            .id(format!("agent-{}:{}", route.server, route.id))
            .role(Role::Button)
            .focusable()
            .tab_stop(true)
            .focus_visible(|s| s.bg(cx.theme().foreground.opacity(0.06)))
            .aria_label(format!("Open {title}"))
            .aria_description(description)
            .w_full()
            .p(px(10.))
            .min_w_0()
            .cursor_pointer()
            .hover(|s| s.bg(cx.theme().foreground.opacity(0.05)))
            .on_click(cx.listener(move |this, _, _, cx| {
                cx.stop_propagation();
                route.open(this, cx);
            }))
            .gap(px(7.))
            .child(
                row()
                    .w(px(18.))
                    .flex_none()
                    .justify_center()
                    .child(self.mark(pending, cx)),
            )
            .child(
                column()
                    .min_w_0()
                    .flex_1()
                    .gap(px(2.))
                    .child(
                        div()
                            .w_full()
                            .truncate()
                            .line_height(px(16.))
                            .font_weight(FontWeight::MEDIUM)
                            .child(title.to_owned()),
                    )
                    .when(!self.subtitle.is_empty(), |line| {
                        line.child(
                            muted(self.subtitle.clone(), cx)
                                .text_size(px(11.))
                                .line_height(px(13.))
                                .truncate(),
                        )
                    }),
            )
            .when_some(self.pull_request.as_ref(), |row, pr| row.child(pr.view(cx)))
            .when_some(machine, |row, machine| {
                row.child(property(
                    "agent-machine",
                    I::Monitor,
                    machine.to_owned(),
                    cx.theme().muted_foreground,
                ))
            })
            .tooltip(move |win, cx| Tooltip::new(tip.clone()).build(win, cx));
        if self.route.target == Target::Unmanaged && self.attention.is_none() {
            return row.into_any_element();
        }
        let agent = self.clone();
        let weak = cx.weak_entity();
        let busy = agents.pending.is_some();
        row.context_menu(move |menu, _, _| agent.menu(menu, &weak, busy))
            .into_any_element()
    }

    fn mark(&self, busy: bool, cx: &App) -> AnyElement {
        let theme = cx.theme();
        if busy {
            return Spinner::new()
                .xsmall()
                .color(theme.muted_foreground)
                .into_any_element();
        }
        match self.mark {
            Mark::Working => return activity(cx),
            Mark::Input => icon(I::CircleQuestionMark, 13.).text_color(theme.warning),
            Mark::Waiting => icon(I::Hourglass, 13.).text_color(theme.muted_foreground),
            Mark::Error => icon(I::TriangleAlert, 13.).text_color(theme.danger),
            Mark::Unread => icon(I::CircleDot, 13.).text_color(theme.link),
            Mark::Harness => {
                desktop_icons::harness(&self.harness, 13.).text_color(theme.muted_foreground)
            }
        }
        .into_any_element()
    }
}

pub(super) fn activity(cx: &App) -> AnyElement {
    const FRAMES: [&str; 10] = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
    let cycle = Duration::from_millis(125 * FRAMES.len() as u64);
    let animation = Animation::new(cycle)
        .repeat_synced()
        .with_steps(FRAMES.len());
    row()
        .size(px(14.))
        .justify_center()
        .font_family(cx.theme().mono_font_family.clone())
        .text_color(cx.theme().muted_foreground)
        .text_size(px(14.))
        .line_height(px(14.))
        .with_animation("agent-activity", animation, |frame, phase| {
            let index = (phase * FRAMES.len() as f32).round() as usize % FRAMES.len();
            frame.child(FRAMES[index])
        })
        .into_any_element()
}

impl Badge {
    fn view(&self, cx: &App) -> Stateful<Div> {
        let tone = match self.state.as_str() {
            "open" => cx.theme().success,
            "closed" => cx.theme().danger,
            "merged" => cx.theme().link,
            _ => cx.theme().muted_foreground,
        };
        property(
            "agent-pr",
            I::GitPullRequest,
            format!("PR #{} · {}", self.number, self.state),
            tone,
        )
    }
}

fn property(id: &'static str, glyph: I, title: String, tone: Hsla) -> Stateful<Div> {
    row()
        .id(id)
        .size(px(16.))
        .flex_none()
        .justify_center()
        .text_color(tone)
        .child(icon(glyph, 12.))
        .tooltip(move |window, cx| Tooltip::new(title.clone()).build(window, cx))
}
