use super::{ClosedPane, Content, Desk, is_primary};
mod turn;
use desktop_core::{navigation::Pane, segment};
use desktop_ui::run_in;
use gpui::{Context, Window};
use serde_json::{Value, json};
use turn::Stop;

struct CloseTarget {
    pane: Pane,
    stop: Option<Stop>,
}

impl CloseTarget {
    fn matches(&self, current: Option<&Stop>) -> bool {
        match (&self.stop, current) {
            (None, None) => true,
            (Some(expected), Some(stop)) => expected.matches(stop),
            _ => false,
        }
    }
}

impl Desk {
    pub(in crate::desk) fn close(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(pane) = self.current().cloned() else {
            return;
        };
        self.request_close(vec![pane], window, cx);
    }

    pub(in crate::desk) fn close_tab(
        &mut self,
        pane: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(ws) = self.nav.pane(pane).map(|p| p.workspace_id.clone()) else {
            return;
        };
        let Some(tree) = self
            .state
            .layouts
            .get(&ws)
            .and_then(|layout| layout.tabs.iter().find(|t| t.contains(pane)))
        else {
            return;
        };
        let mut leaves = Vec::new();
        tree.leaves(&mut leaves);
        let items = leaves
            .into_iter()
            .filter_map(|id| self.nav.pane(id).cloned())
            .collect();
        self.request_close(items, window, cx);
    }

    fn working_owner(&self, pane: &Pane, cx: &gpui::App) -> Option<Stop> {
        let (client, session) = self.chat_owner(pane, cx)?;
        Stop::capture(client, session)
    }

    fn local_pane(&self, pane: &Pane) -> bool {
        crate::layout::LocalTab::matches(pane)
            || self.client.is_runner() && self.state.runner_tabs.owns(pane)
    }

    pub(in crate::desk) fn request_close(
        &mut self,
        panes: Vec<Pane>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.checking_close || crate::confirm::active(cx) {
            return;
        }
        if panes
            .iter()
            .any(|pane| self.opening_tabs.reserved(&pane.id))
        {
            return;
        }
        let Some(ws) = panes
            .first()
            .and_then(|p| self.nav.workspace(&p.workspace_id))
            .filter(|ws| !ws.is_archived)
        else {
            return;
        };
        let all_local = panes.iter().all(|pane| self.local_pane(pane));
        if panes.len()
            == self
                .nav
                .panes_for(&ws.id)
                .filter(|pane| crate::desk::reconcile::supported(pane))
                .count()
        {
            crate::confirm::ask(
                crate::confirm::Question::CloseWindow,
                window,
                cx,
                |_, _, w, cx| {
                    if !crate::shell::tray::hide(w, cx) {
                        desktop_ui::close_window(w, cx);
                    }
                },
            );
            return;
        }
        if panes.iter().any(|pane| is_primary(ws, pane)) {
            self.notice = Some("The main chat stays open with its workspace.".into());
            cx.notify();
            return;
        }
        if self.client.is_runner() && !all_local {
            self.notice = Some("Only tabs opened on this device can be closed here.".into());
            cx.notify();
            return;
        }
        let panes: Vec<_> = panes
            .into_iter()
            .map(|pane| CloseTarget {
                stop: self.working_owner(&pane, cx),
                pane,
            })
            .collect();
        if !panes.iter().any(|target| target.stop.is_some()) {
            self.close_validated(panes, false, window, cx);
            return;
        }
        let mut panes = panes;
        self.checking_close = true;
        run_in(window, cx, async move {
            for stop in panes.iter_mut().filter_map(|item| item.stop.as_mut()) {
                stop.arm().await?;
            }
            Ok(panes)
        }, |this,result,w,cx| {
            this.checking_close = false;
            let Ok(panes)=result else {
                this.notice = Some("Couldn’t verify the working chat. Check its current turn before closing it.".into());
                this.refresh();
                return;
            };
            if this.visible && this.workspace().is_some_and(|ws|ws.id==panes[0].pane.workspace_id) {
                this.confirm_close(panes,w,cx);
            }
        }).detach();
    }

    fn confirm_close(
        &mut self,
        panes: Vec<CloseTarget>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self
            .profile
            .read(cx)
            .preferences
            .settings
            .confirm_before_closing_working_chat
        {
            self.close_validated(panes, false, window, cx);
            return;
        }
        let question = if panes.len() > 1 {
            crate::confirm::Question::StopTab
        } else {
            crate::confirm::Question::StopChat
        };
        crate::confirm::ask(question, window, cx, move |this, suppress, w, cx| {
            this.close_validated(panes, suppress, w, cx);
        });
    }

    fn close_validated(
        &mut self,
        panes: Vec<CloseTarget>,
        suppress: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let validated = panes
            .into_iter()
            .map(|target| {
                let pane = self.nav.pane(&target.pane.id)?;
                if self.opening_tabs.reserved(&pane.id) {
                    return None;
                }
                let ws = self.nav.workspace(&pane.workspace_id)?;
                let stop = self.working_owner(pane, cx);
                ((self.local_pane(pane) || !self.client.is_runner() && self.offline.is_none())
                    && ws.server_id == self.machine.id
                    && can_close(ws, &target.pane, pane)
                    && target.matches(stop.as_ref()))
                .then(|| (pane.clone(), target.stop))
            })
            .collect::<Option<Vec<_>>>();
        let Some(validated) = validated else {
            self.notice =
                Some("This tab changed. Check the current panes before closing it.".into());
            cx.notify();
            return;
        };
        if validated
            .iter()
            .any(|(pane, _)| match self.views.get(&pane.id) {
                Some(Content::New(launcher)) => launcher.read(cx).copying_attachments(),
                Some(Content::Chat(_, chat)) => chat.read(cx).copying_attachments(cx),
                _ => false,
            })
        {
            self.notice = Some("Wait for files to finish copying before closing this tab.".into());
            cx.notify();
            return;
        }
        if suppress {
            self.profile.update(cx, |profile, cx| {
                profile.change_settings(cx, |settings| {
                    settings.confirm_before_closing_working_chat = false
                });
            });
        }
        self.notice = None;
        let mut local_change = false;
        for (pane, stop) in validated {
            let closed = ClosedPane::capture(self, &pane, cx);
            if crate::layout::LocalTab::matches(&pane) {
                self.state.local_tabs.retain(|tab| tab.id != pane.id);
                if let Some(closed) = closed {
                    self.remember_closed(closed);
                }
                local_change = true;
            } else {
                if self.client.is_runner() {
                    local_change |= self.close_runner_pane(&pane, closed, cx);
                } else {
                    self.close_server_pane(pane, stop, closed, window, cx);
                }
            }
        }
        if local_change {
            self.finish_close(window, cx);
        }
    }

    fn close_runner_pane(
        &mut self,
        pane: &Pane,
        closed: Option<ClosedPane>,
        cx: &mut Context<Self>,
    ) -> bool {
        if !self.client.is_runner()
            || self.client.runner_device() != Some(self.machine.id.as_str())
            || !self.state.runner_tabs.remove(&mut self.nav, pane)
        {
            return false;
        }
        self.close_terminal(pane, self.mounted_shell(pane, cx), None, cx);
        if let Some(closed) = closed {
            self.remember_closed(closed);
        }
        true
    }

    fn finish_close(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let previous = self.destination();
        self.reconcile(window, cx);
        self.show(previous != self.destination(), window, cx);
        self.save(cx);
    }

    pub(in crate::desk) fn close_deleted_file(
        &mut self,
        original: Pane,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(pane) = self.nav.pane(&original.id) else {
            return;
        };
        let Some(ws) = self.nav.workspace(&pane.workspace_id) else {
            return;
        };
        if !can_close(ws, &original, pane)
            || !matches!(pane.pane_type.as_str(), "file" | "markdown")
        {
            return;
        }
        let pane = pane.clone();
        if self.client.is_runner() {
            if ws.server_id == self.machine.id && self.close_runner_pane(&pane, None, cx) {
                self.finish_close(window, cx);
            }
            return;
        }
        self.close_server_pane(pane, None, None, window, cx);
    }

    pub(super) fn close_server_pane(
        &mut self,
        pane: Pane,
        stop: Option<Stop>,
        closed: Option<ClosedPane>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.client.is_runner() {
            return;
        }
        let client = self.client.clone();
        let path = format!(
            "/v1/workspaces/{}/panes/{}/close",
            segment(&pane.workspace_id),
            segment(&pane.id)
        );
        let terminal = self.mounted_shell(&pane, cx);
        let mounted = terminal.is_some();
        let key = super::terminal_key(&pane, self.machine_id())
            .filter(|_| !mounted)
            .map(str::to_owned);
        run_in(
            window,
            cx,
            async move {
                if mounted || stop.is_some() {
                    client.verify_connection().await?;
                }
                if let Some(stop) = &stop {
                    stop.recheck().await?;
                }
                let restored = match key {
                    Some(key) => desktop_terminal::ShellTarget::lookup(client.clone(), key).await?,
                    None => None,
                };
                client.post::<Value>(&path, &json!({})).await?;
                let stopped = match stop {
                    Some(stop) => stop.cancel().await.is_ok(),
                    None => true,
                };
                Ok((stopped, restored))
            },
            move |this, result, window, cx| {
                this.finish_plugin_close(&pane.id, result.is_ok(), window, cx);
                let (stopped, restored) = match result {
                    Ok(result) => result,
                    Err(e) => {
                        this.notice = Some(format!("{e:#}"));
                        return;
                    }
                };
                if !stopped {
                    this.notice =
                        Some("The pane closed. Check the chat to see whether the agent is still working.".into());
                }
                if this.nav.pane(&pane.id).is_some_and(|current| {
                    this.nav
                        .workspace(&pane.workspace_id)
                        .is_none_or(|ws| {
                            !can_close(ws, &pane, current)
                                && !closed.as_ref().is_some_and(|saved| {
                                    saved.promoted_during_close(ws, current, &this.machine.id)
                                })
                        })
                }) {
                    this.refresh();
                    return;
                }
                this.close_terminal(&pane, terminal, restored, cx);
                this.nav.panes.retain(|item| item.id != pane.id);
                if let Some(closed) = closed {
                    this.remember_closed(closed);
                }
                this.finish_close(window, cx);
            },
        )
        .detach();
    }
}
pub(super) fn can_close(
    ws: &desktop_core::navigation::Workspace,
    original: &Pane,
    current: &Pane,
) -> bool {
    !ws.is_archived
        && !is_primary(ws, current)
        && ws.id == current.workspace_id
        && current.resource_kind == original.resource_kind
        && current.resource_server_id == original.resource_server_id
        && current.workspace_id == original.workspace_id
        && current.id == original.id
        && current.created_at == original.created_at
        && current.checkout_id == original.checkout_id
        && current.provider_id == original.provider_id
        && current.pane_type == original.pane_type
        && current.resource_id == original.resource_id
}

fn working_chat(session: &desktop_core::navigation::Session) -> bool {
    session.sidebar_state == "inProgress"
        && !session.is_archived
        && (session.is_detached || session.created_by_agent_id.is_none())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn confirmation_never_closes_the_main_chat_or_a_replaced_resource() {
        let mut ws:desktop_core::navigation::Workspace=serde_json::from_value(json!({
            "id":"w","projectId":"p","serverId":"host","name":"Workspace","handle":"dev","createdAt":"",
            "isArchived":false,"mainSessionId":"main"
        })).unwrap();
        let side:Pane=serde_json::from_value(json!({
            "id":"tab","workspaceId":"w","title":"Chat","providerId":"codevisor","paneType":"chat",
            "revision":1,"createdAt":"","resourceKind":"session","resourceId":"side","resourceServerId":"host"
        })).unwrap();
        assert!(can_close(&ws, &side, &side));
        let mut replacement = side.clone();
        replacement.created_at = "new".into();
        assert!(!can_close(&ws, &side, &replacement));
        let mut other = side.clone();
        other.resource_server_id = Some("elsewhere".into());
        assert!(!can_close(&ws, &side, &other));
        other = side.clone();
        other.resource_kind = None;
        assert!(!can_close(&ws, &side, &other));
        other = side.clone();
        other.resource_id = Some("main".into());
        assert!(!can_close(&ws, &other, &other));
        ws.is_archived = true;
        assert!(!can_close(&ws, &side, &side));
        ws.is_archived = false;
        ws.id = "other".into();
        assert!(!can_close(&ws, &side, &side));
    }

    #[test]
    fn closing_a_split_cannot_cancel_a_new_turn_or_a_reconnected_guest() {
        let owner = || {
            Stop::capture(
            desktop_core::Client::new("http://127.0.0.1:3000", None).unwrap(),
            serde_json::from_value(json!({"id":"s","projectId":"p","title":"Chat","harnessId":"h","serverId":"linux","createdAt":"start","sidebarState":"inProgress"})).unwrap()
        ).unwrap()
        };
        let guest = owner();
        let pane: Pane = serde_json::from_value(json!({
            "id":"tab","workspaceId":"w","title":"Chat","providerId":"codevisor","paneType":"chat",
            "revision":1,"createdAt":"","resourceKind":"session","resourceId":"s","resourceServerId":"linux"
        })).unwrap();
        let mut target = CloseTarget {
            pane,
            stop: Some(guest.clone()),
        };
        assert!(target.matches(Some(&guest.clone())));
        assert!(!target.matches(Some(&owner())));
        assert!(!target.matches(None));
        target.stop = None;
        assert!(!target.matches(Some(&guest)));
        assert!(target.matches(None));
    }

    #[test]
    fn closing_an_agent_owned_chat_does_not_interrupt_its_owner() {
        let mut session = serde_json::from_value(json!({
            "id":"chat","projectId":"project","title":"Chat", "harnessId":"harness",
            "createdAt":"", "sidebarState":"inProgress", "createdByAgentId":"owner"
        }))
        .unwrap();
        assert!(!working_chat(&session));
        session.is_detached = true;
        assert!(working_chat(&session));
        session.is_detached = false;
        session.created_by_agent_id = None;
        assert!(working_chat(&session));
        session.sandbox_suspended = true;
        assert_eq!(session.display_state(), "idle");
        assert!(working_chat(&session));
        session.sidebar_state = "idle".into();
        assert!(!working_chat(&session));
    }
}
