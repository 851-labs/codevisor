use super::{Desk, Pane};
use desktop_core::navigation::{AgentPaneStatus, Session};
use desktop_ui::row;
use gpui::{Animation, AnimationExt, AnyElement, App, Role, div, prelude::*, px};
use gpui_component::{ActiveTheme, tooltip::Tooltip};
use std::time::Duration;

impl Desk {
    pub(super) fn chat_tab_icon(&self, pane: &Pane, cx: &App) -> Option<AnyElement> {
        let pane = self.bot_pages.pane(&pane.id).unwrap_or(pane);
        let id = pane.session_id()?;
        if pane
            .resource_server_id
            .as_deref()
            .is_some_and(|server| server != self.machine.id)
        {
            let (_, session) = self.chat_owner(pane, cx)?;
            return Some(chat(&session, cx));
        }
        Some(chat(self.nav.session(id)?, cx))
    }
}

fn chat(session: &Session, cx: &App) -> AnyElement {
    if let Some(status) = session.pane_status() {
        return indicator(status, "chat", cx);
    }
    slot()
        .child(desktop_icons::harness(&session.harness_id, 13.))
        .into_any_element()
}

fn slot() -> gpui::Div {
    row().w(px(18.)).flex_none().justify_center()
}

pub(super) fn indicator(status: AgentPaneStatus, subject: &'static str, cx: &App) -> AnyElement {
    let slot = slot().id("pane-activity").role(Role::Status);
    let red = if cx.theme().is_dark() {
        0xff453a
    } else {
        0xff3b30
    };
    let red: gpui::Hsla = gpui::rgb(red).into();
    let dot = div().rounded_full();
    match status {
        AgentPaneStatus::Working => slot
            .aria_label("Working")
            .tooltip(|window, cx| Tooltip::new("Working").build(window, cx))
            .child(working(cx)),
        AgentPaneStatus::Unread => slot
            .aria_label("Unread")
            .child(dot.size(px(10.)).bg(cx.theme().primary)),
        AgentPaneStatus::ActionRequired => slot
            .aria_label("Action required")
            .tooltip(move |window, cx| {
                Tooltip::new(format!("This {subject} needs your response")).build(window, cx)
            })
            .child(
                dot.size(px(10.))
                    .bg(red.opacity(0.18))
                    .border(px(1.25))
                    .border_color(red),
            ),
        AgentPaneStatus::Error => slot
            .aria_label(format!("Unread {subject} error"))
            .tooltip(move |window, cx| {
                Tooltip::new(format!("This {subject} ended with an error")).build(window, cx)
            })
            .child(dot.size(px(8.)).bg(red)),
    }
    .into_any_element()
}

fn working(cx: &App) -> AnyElement {
    const FRAMES: [&str; 10] = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
    let glyph = row()
        .size(px(14.))
        .justify_center()
        .font_family(cx.theme().mono_font_family.clone())
        .text_color(cx.theme().muted_foreground)
        .text_size(px(14.))
        .line_height(px(14.));
    if cx.reduce_motion() {
        return glyph.child(FRAMES[0]).into_any_element();
    }
    let cycle = Duration::from_millis(125 * FRAMES.len() as u64);
    let animation = Animation::new(cycle)
        .repeat_synced()
        .with_steps(FRAMES.len());
    glyph
        .with_animation("working", animation, |frame, phase| {
            let index = (phase * FRAMES.len() as f32).round() as usize % FRAMES.len();
            frame.child(FRAMES[index])
        })
        .into_any_element()
}
