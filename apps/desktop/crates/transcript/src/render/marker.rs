use crate::model::event::{Event, EventMarker, Kind};
use desktop_ui::{icon, row};
use gpui::{
    Anchor, AnyElement, App, Context, Div, FontWeight, StyleRefinement, Window, div, prelude::*, px,
};
use gpui_component::{
    ActiveTheme, Sizable,
    button::{Button, ButtonVariants},
    label::Label,
    popover::Popover,
};
use gpui_kit_assets::IconName as Icon;
use std::sync::Arc;

#[cfg(test)]
mod tests;

pub(super) fn fork(text: &str, cx: &App) -> AnyElement {
    row()
        .w_full()
        .gap(px(6.))
        .min_h(px(24.))
        .text_size(px(13.))
        .text_color(cx.theme().muted_foreground)
        .child(icon(Icon::GitBranch, 14.))
        .child(div().min_w_0().child(text.to_owned()))
        .into_any_element()
}

pub(super) fn event(
    marker: &Arc<EventMarker>,
    bot: bool,
    can_open_thread: bool,
    window: &Window,
    cx: &mut Context<crate::TranscriptPane>,
) -> AnyElement {
    let summary = Summary::new(marker, bot);
    let trigger = Button::new("event-title")
        .ghost()
        .compact()
        .xsmall()
        .rounded(px(12.))
        .max_w_full()
        .accessibility_label(summary.sentence())
        .child(summary.label(bot, cx));
    if bot
        && can_open_thread
        && let Some(id) = marker
            .thread_id
            .clone()
            .filter(|id| crate::media::valid_id(id))
    {
        let button =
            trigger
                .tooltip("Open thread")
                .on_click(cx.listener(move |pane, _, window, cx| {
                    cx.stop_propagation();
                    pane.open_bot_thread(&id, window, cx);
                }));
        return row()
            .w_full()
            .min_w_0()
            .justify_center()
            .pt(px(8.))
            .child(button)
            .into_any_element();
    }
    let marker = marker.clone();
    let viewport = window.viewport_size();
    let popover = Popover::new("event-details")
        .anchor(Anchor::TopCenter)
        .trigger_style(StyleRefinement::default().min_w_0().max_w_full())
        .trigger(trigger)
        .arrow(true)
        .p_0()
        .w(px(460.).min((viewport.width - px(32.)).max(px(1.))))
        .content(move |_, _, cx| {
            div()
                .id("event-body")
                .max_h(px(420.).min((viewport.height - px(56.)).max(px(1.))))
                .overflow_y_scroll()
                .p(px(14.))
                .text_size(px(13.))
                .text_color(cx.theme().muted_foreground)
                .font_family(cx.theme().mono_font_family.clone())
                .child(Label::new(marker.body()).selectable(true))
        });
    let rule = || {
        div()
            .flex_1()
            .h(px(1.))
            .bg(cx.theme().foreground.opacity(0.1))
    };
    row()
        .w_full()
        .min_w_0()
        .justify_center()
        .gap(px(10.))
        .when(bot, |row| row.pt(px(8.)))
        .when(!bot, |row| row.child(rule()))
        .child(popover)
        .when(!bot, |row| row.child(rule()))
        .into_any_element()
}

struct Summary {
    title: String,
    name: Option<String>,
    icon: Option<Icon>,
    trailing: bool,
}

impl Summary {
    fn new(marker: &EventMarker, bot: bool) -> Self {
        if bot
            && marker.thread_id.is_some()
            && let Some(last) = marker.events.last()
        {
            return Self::thread(last, marker.events.len());
        }
        match marker.events.first() {
            Some(first) => Self::single(first),
            None => Self::generic(),
        }
    }

    fn single(event: &Event) -> Self {
        let failed = event.get("status") == Some("failed") || event.get("state") == Some("failed");
        match event.kind {
            Kind::Plugin => {
                let title = event
                    .get("label")
                    .or_else(|| event.get("eventTitle"))
                    .unwrap_or("Plugin event");
                Self::notice(title, plugin_symbol(event.get("symbol")))
            }
            Kind::ThreadMessage => {
                let outgoing = event.get("to").is_some();
                let title = if outgoing {
                    "Sent a message to"
                } else {
                    "sent a message"
                };
                Self::party(event, title.to_owned(), outgoing)
            }
            Kind::AgentMessage => Self::agent("sent a message"),
            Kind::TurnEnded if event.get("stopKind") == Some("usageLimit") => {
                Self::agent("paused at its usage limit")
            }
            Kind::TurnEnded => Self::agent("finished"),
            Kind::Waiting if event.get("kind") == Some("planApproval") => {
                Self::agent("proposed a plan")
            }
            Kind::Waiting => Self::agent("asked a question"),
            Kind::Errored => Self::agent("hit an error"),
            Kind::JobFinished => Self::notice(
                if failed { "Job failed" } else { "Job finished" },
                Icon::Terminal,
            ),
            Kind::TaskFinished => Self::notice(
                if failed {
                    "Background task failed"
                } else {
                    "Background task finished"
                },
                Icon::Terminal,
            ),
            Kind::Restarted => Self::notice("Codevisor restarted", Icon::RotateCw),
            Kind::UsageLimitReset => Self::notice("Usage limit reset", Icon::Clock),
            Kind::Answered => Self::notice("Answer delivered", Icon::CircleQuestionMark),
            Kind::BotCreated => Self::notice("Bot created", Icon::Sparkles),
            Kind::Bookkeeping => Self::generic(),
        }
    }

    fn notice(title: &str, icon: Icon) -> Self {
        Self {
            title: title.to_owned(),
            name: None,
            icon: Some(icon),
            trailing: false,
        }
    }

    fn generic() -> Self {
        Self::notice("Codevisor event", Icon::Zap)
    }

    fn agent(title: &str) -> Self {
        Self {
            name: Some("Agent".into()),
            ..Self::notice(title, Icon::CircleUserRound)
        }
    }

    fn party(event: &Event, title: String, trailing: bool) -> Self {
        let name = event
            .get("name")
            .filter(|name| !name.is_empty())
            .unwrap_or("Agent");
        Self {
            title,
            name: Some(name.to_owned()),
            icon: Some(Icon::MessagesSquare),
            trailing,
        }
    }

    fn thread(event: &Event, count: usize) -> Self {
        let noun = if count == 1 { "message" } else { "messages" };
        if crate::bot_thread::is_voice(event.get("botId"), event.get("agentId")) {
            return Self {
                title: format!("{count} voice {noun}"),
                name: None,
                icon: None,
                trailing: false,
            };
        }
        Self::party(event, format!("{count} {noun} with"), true)
    }

    fn sentence(&self) -> String {
        match &self.name {
            Some(name) if self.trailing => format!("{} {name}", self.title),
            Some(name) => format!("{name} {}", self.title),
            None => self.title.clone(),
        }
    }

    fn label(self, bot: bool, cx: &App) -> Div {
        let secondary = cx.theme().muted_foreground;
        let title = || div().min_w_0().truncate().child(self.title.clone());
        let size = if bot && !self.trailing { 12. } else { 14. };
        row()
            .min_w_0()
            .gap(px(if bot { 4. } else { 6. }))
            .text_size(px(if bot { 11. } else { 12. }))
            .font_weight(if bot {
                FontWeight::MEDIUM
            } else {
                FontWeight::NORMAL
            })
            .text_color(if bot {
                secondary.opacity(0.78)
            } else {
                secondary
            })
            .when(self.trailing, |label| label.child(title()))
            .when_some(self.icon, |label, glyph| label.child(icon(glyph, size)))
            .when_some(self.name, |label, name| {
                label.child(
                    div()
                        .min_w_0()
                        .max_w(px(180.))
                        .truncate()
                        .text_color(if bot {
                            secondary
                        } else {
                            cx.theme().foreground
                        })
                        .child(name),
                )
            })
            .when(!self.trailing, |label| label.child(title()))
    }
}

fn plugin_symbol(symbol: Option<&str>) -> Icon {
    match symbol {
        Some("clock") => Icon::Clock,
        Some("bolt") => Icon::Zap,
        Some("bell") => Icon::Bell,
        Some("terminal") => Icon::Terminal,
        Some("envelope") => Icon::Mail,
        Some("sparkles") => Icon::Sparkles,
        _ => Icon::Puzzle,
    }
}
