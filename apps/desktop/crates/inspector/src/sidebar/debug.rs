#[cfg(test)]
mod tests;

use super::{Inspector, Tab};
use crate::widgets::label;
use desktop_core::navigation::Navigation;
use desktop_ui::{icon, row, run};
use gpui::{prelude::*, *};
use gpui_component::ActiveTheme;
use gpui_kit_assets::IconName as I;
use serde::Deserialize;

const REQUEST: &str = "Bot transcript";
const TITLE: &str = "Show Full Transcript";

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BotTranscriptEvent {
    pub server_id: String,
    pub session_id: String,
}

#[derive(Default)]
pub(super) struct DebugSection {
    enabled: bool,
    candidate: Option<BotTranscriptEvent>,
    verified: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Bot {
    server_id: String,
    workspace_id: String,
    session_id: String,
    is_archived: bool,
}

impl Inspector {
    pub fn set_developer_mode(&mut self, enabled: bool, cx: &mut Context<Self>) {
        if !self.debug.set_enabled(enabled) {
            return;
        }
        self.loading.remove(REQUEST);
        self.load_debug(cx);
        cx.notify();
    }

    pub(super) fn set_debug_source(&mut self, server: &str, nav: &Navigation) -> bool {
        let session = self
            .session_id
            .as_deref()
            .filter(|_| !self.clients.split() && !self.clients.workspace.is_runner());
        let candidate = BotTranscriptEvent::candidate(server, nav, &self.workspace_id, session);
        if !self.debug.set_candidate(candidate) {
            return false;
        }
        self.loading.remove(REQUEST);
        true
    }

    pub(super) fn load_debug(&mut self, cx: &mut Context<Self>) {
        if self.tab != Tab::Info || self.loading.contains_key(REQUEST) {
            return;
        }
        let Some(target) = self.debug.target().cloned() else {
            return;
        };
        let client = self.clients.workspace.clone();
        let task = run(
            cx,
            async move { client.get::<Vec<Bot>>("/v1/bots").await },
            move |this, result, _| {
                this.loading.remove(REQUEST);
                this.debug.verify(
                    &target,
                    &this.workspace_id,
                    result.as_deref().unwrap_or_default(),
                );
            },
        );
        self.loading.insert(REQUEST, task);
    }

    pub(super) fn debug_card(&self, cx: &Context<Self>) -> Option<Div> {
        let target = self.debug.transcript()?.clone();
        let button = row()
            .id("bot-transcript")
            .role(Role::Button)
            .aria_label(TITLE)
            .focusable()
            .tab_stop(true)
            .focus_visible(|s| s.bg(cx.theme().foreground.opacity(0.06)))
            .w_full()
            .min_w_0()
            .p(px(10.))
            .gap(px(10.))
            .cursor_pointer()
            .hover(|s| s.bg(cx.theme().foreground.opacity(0.05)))
            .child(
                row()
                    .w(px(20.))
                    .flex_none()
                    .justify_center()
                    .text_color(cx.theme().muted_foreground)
                    .child(icon(I::FileText, 15.)),
            )
            .child(label(TITLE))
            .child(
                div()
                    .text_color(cx.theme().muted_foreground)
                    .child(icon(I::SquareArrowOutUpRight, 13.)),
            )
            .on_click(cx.listener(move |this, _, _, cx| {
                cx.stop_propagation();
                if this.tab == Tab::Info
                    && !this.collapsed.contains("Debug")
                    && this.debug.transcript() == Some(&target)
                {
                    cx.emit(target.clone());
                }
            }));
        Some(self.full_width_card("Debug", [button.into_any_element()], cx))
    }
}

impl BotTranscriptEvent {
    pub fn matches_workspace(&self, server: &str, nav: &Navigation, workspace: &str) -> bool {
        Self::candidate(server, nav, workspace, Some(&self.session_id)).as_ref() == Some(self)
    }

    fn candidate(
        server: &str,
        nav: &Navigation,
        workspace: &str,
        inspected: Option<&str>,
    ) -> Option<Self> {
        let inspected = inspected?;
        let ws = nav.workspace(workspace)?;
        if server.is_empty()
            || ws.server_id != server
            || ws.is_archived
            || !nav.project(&ws.project_id)?.is_bot
        {
            return None;
        }
        let session = nav.session(inspected)?;
        if session.is_archived
            || !session.project_id.eq_ignore_ascii_case(&ws.project_id)
            || session
                .workspace_id
                .as_deref()
                .is_some_and(|id| !id.eq_ignore_ascii_case(workspace))
        {
            return None;
        }
        Some(Self {
            server_id: server.to_owned(),
            session_id: session.id.clone(),
        })
    }
}

impl DebugSection {
    pub(super) fn hide(&mut self) {
        self.verified = false;
    }

    fn set_enabled(&mut self, enabled: bool) -> bool {
        if self.enabled == enabled {
            return false;
        }
        self.enabled = enabled;
        self.hide();
        true
    }

    fn set_candidate(&mut self, candidate: Option<BotTranscriptEvent>) -> bool {
        if self.candidate == candidate {
            return false;
        }
        self.candidate = candidate;
        self.hide();
        true
    }

    fn target(&self) -> Option<&BotTranscriptEvent> {
        self.candidate.as_ref().filter(|_| self.enabled)
    }

    fn verify(&mut self, target: &BotTranscriptEvent, workspace: &str, bots: &[Bot]) {
        if self.target() != Some(target) {
            return;
        }
        self.verified = bots.iter().any(|bot| {
            !bot.is_archived
                && bot.server_id == target.server_id
                && bot.workspace_id.eq_ignore_ascii_case(workspace)
                && bot.session_id.eq_ignore_ascii_case(&target.session_id)
        });
    }

    pub(super) fn transcript(&self) -> Option<&BotTranscriptEvent> {
        self.target().filter(|_| self.verified)
    }
}
