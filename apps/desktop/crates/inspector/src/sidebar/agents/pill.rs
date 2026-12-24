use super::{Agent, ChildAgents, view::activity};
use crate::sidebar::view::card_rows;
use desktop_ui::{column, row};
use gpui::{prelude::*, *};
use gpui_component::{
    ActiveTheme, Sizable,
    button::{Button, ButtonCustomVariant, ButtonVariants},
    popover::Popover,
};
use std::sync::LazyLock;

static DIGITS: LazyLock<FontFeatures> =
    LazyLock::new(|| FontFeatures(vec![("tnum".into(), 1)].into()));

struct Summary<'a> {
    title: String,
    working: usize,
    harness: Option<&'a str>,
}

impl<'a> Summary<'a> {
    fn new(children: &'a [Agent]) -> Option<Self> {
        let first = children.first()?;
        let title = match children.len() {
            1 => "1 Agent".to_owned(),
            count => format!("{count} Agents"),
        };
        let working = children.iter().filter(|agent| agent.working).count();
        let harness = first.harness.as_str();
        let shared = !harness.is_empty() && children.iter().all(|agent| agent.harness == harness);
        Some(Self {
            title,
            working,
            harness: shared.then_some(harness),
        })
    }

    fn label(&self) -> String {
        if self.working > 0 {
            format!("{}, {} working", self.title, self.working)
        } else {
            self.title.clone()
        }
    }

    fn glyph(&self, cx: &App) -> AnyElement {
        let muted = cx.theme().muted_foreground;
        if self.working > 0 {
            return activity(cx);
        }
        match self.harness {
            Some(id) => desktop_icons::harness(id, 13.)
                .text_color(muted)
                .into_any_element(),
            None => div()
                .size(px(6.))
                .rounded_full()
                .bg(muted)
                .into_any_element(),
        }
    }

    fn button(self, open: bool, cx: &App) -> Button {
        let hover = cx.theme().foreground.opacity(0.06);
        Button::new("child-agents")
            .custom(ButtonCustomVariant::new(cx).hover(hover).active(hover))
            .small()
            .active(|s| s.opacity(0.8))
            .h(px(28.))
            .pl(px(6.))
            .pr(px(10.))
            .rounded(px(14.))
            .border_1()
            .border_color(cx.theme().foreground.opacity(0.1))
            .bg(cx.theme().background)
            .accessibility_id("child-agents")
            .accessibility_label(self.label())
            .aria_expanded(open)
            .tooltip("Show child agents")
            .on_click(|_, _, cx| cx.stop_propagation())
            .child(
                row()
                    .gap(px(4.))
                    .text_size(px(12.))
                    .font_features(DIGITS.clone())
                    .child(row().w(px(18.)).justify_center().child(self.glyph(cx)))
                    .child(self.title),
            )
    }
}

impl Render for ChildAgents {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let Some(summary) = Summary::new(&self.agents.children) else {
            return div().hidden().into_any_element();
        };
        Popover::new("child-agents-popover")
            .anchor(Anchor::BottomCenter)
            .arrow(true)
            .trigger_style(StyleRefinement::default().flex_none())
            .trigger(summary.button(self.open, cx))
            .open(self.open)
            .w(px(300.))
            .rounded(px(14.))
            .p(px(10.))
            .when(self.open, |popup| popup.child(self.rows(cx)))
            .on_open_change(cx.listener(|this, open: &bool, _, cx| {
                this.open = *open && !this.is_empty();
                cx.notify();
            }))
            .into_any_element()
    }
}

impl ChildAgents {
    fn rows(&self, cx: &Context<Self>) -> Stateful<Div> {
        let rows = self
            .agents
            .children
            .iter()
            .map(|agent| agent.row(&self.agents, Some(&agent.route.server), cx));
        column()
            .id("child-agent-list")
            .w_full()
            .max_h(px(360.))
            .overflow_y_scroll()
            .text_size(px(12.))
            .text_color(cx.theme().foreground)
            .child(card_rows(rows, cx).flex_none())
            .when_some(self.error.as_ref(), |list, error| {
                list.child(
                    div()
                        .mt(px(6.))
                        .text_color(cx.theme().danger)
                        .child(error.clone()),
                )
            })
    }
}

#[cfg(test)]
mod tests {
    use super::Summary;
    use crate::sidebar::agents::{
        Agents, Navigation,
        tests::{chat, client},
    };

    #[test]
    fn summary_counts_working_chats_independently_of_row_alerts() {
        let mut fork = chat("fork", "");
        fork.created_by_agent_id = None;
        fork.forked_from_agent_id = Some("root".into());
        fork.forked_from_agent_machine_id = Some("desk".into());
        fork.has_unread_error = true;
        fork.sidebar_state = "inProgress".into();
        fork.harness_id = "claude-code".into();
        let nav = Navigation {
            sessions: vec![chat("root", ""), chat("a", ""), chat("b", ""), fork],
            ..Default::default()
        };
        let agents = Agents::related(("desk", &client(), &nav), Some("root"));
        let children = &agents.children;
        assert!(Summary::new(&[]).is_none());
        assert_eq!(Summary::new(&children[..1]).unwrap().label(), "1 Agent");
        let idle = Summary::new(&children[..2]).unwrap();
        assert_eq!(idle.label(), "2 Agents");
        assert_eq!(idle.harness, Some("codex"));
        let mixed = Summary::new(children).unwrap();
        assert_eq!(mixed.label(), "3 Agents, 1 working");
        assert_eq!(mixed.harness, None);
    }
}
