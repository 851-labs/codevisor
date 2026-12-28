use super::{ClosedPane, Content, Desk, is_primary};
mod turn;
use desktop_core::{
    navigation::{Navigation, Pane, Workspace},
    segment,
};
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

    fn workspace_for_close<'p>(&self, panes: impl Iterator<Item = &'p Pane>) -> Option<&Workspace> {
        workspace_for_close(
            &self.nav,
            panes,
            |id| self.opening_tabs.reserved(id),
            |id| self.archives.active(id),
        )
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
        let Some(ws) = self.workspace_for_close(panes.iter()) else {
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
                move |this, _, w, cx| {
                    if this.workspace_for_close(panes.iter()).is_none() {
                        return;
                    }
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
        if self
            .workspace_for_close(panes.iter().map(|target| &target.pane))
            .is_none()
        {
            return;
        }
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
        let Some(ws) = self.workspace_for_close(panes.iter().map(|target| &target.pane)) else {
            return;
        };
        let validated = panes
            .into_iter()
            .map(|target| {
                let pane = self.nav.pane(&target.pane.id)?;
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
        let Some((pane, closed)) = ClosedPane::deleted_file(self, &original, cx) else {
            return;
        };
        if self.client.is_runner() {
            if self.close_runner_pane(&pane, Some(closed), cx) {
                self.finish_close(window, cx);
            }
            return;
        }
        self.close_server_pane(pane, None, Some(closed), window, cx);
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
                if !this.accepts_server_close(&pane, closed.as_ref()) {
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

    fn accepts_server_close(&self, pane: &Pane, closed: Option<&ClosedPane>) -> bool {
        if closed.is_some_and(|saved| !saved.accepts_file_close(self)) {
            return false;
        }
        let Some(current) = self.nav.pane(&pane.id) else {
            return true;
        };
        let Some(ws) = self.nav.workspace(&pane.workspace_id) else {
            return false;
        };
        can_close(ws, pane, current)
            || closed
                .is_some_and(|saved| saved.promoted_during_close(ws, current, &self.machine.id))
    }
}

fn workspace_for_close<'a, 'p>(
    nav: &'a Navigation,
    panes: impl Iterator<Item = &'p Pane>,
    reserved: impl Fn(&str) -> bool,
    archiving: impl FnOnce(&str) -> bool,
) -> Option<&'a Workspace> {
    let mut panes = panes.peekable();
    let ws = nav.workspace(&panes.peek()?.workspace_id)?;
    if ws.is_archived || archiving(&ws.id) {
        return None;
    }
    if panes.any(|pane| pane.workspace_id != ws.id || reserved(&pane.id)) {
        return None;
    }
    Some(ws)
}

pub(super) fn can_close(ws: &Workspace, original: &Pane, current: &Pane) -> bool {
    !ws.is_archived
        && !is_primary(ws, current)
        && ws.id == current.workspace_id
        && same_pane(original, current)
}

pub(super) fn same_pane(original: &Pane, current: &Pane) -> bool {
    current.resource_kind == original.resource_kind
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
mod tests;
