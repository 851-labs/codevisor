mod check;
#[cfg(test)]
mod tests;

use super::{Content, Desk, closing};
use crate::layout::LocalTab;
use desktop_core::{
    ConnectionId, ServerError,
    navigation::{Navigation, Pane},
};
use gpui::{App, Context, Window};
use serde_json::Value;
use std::sync::Arc;

pub(in crate::desk) struct Reset {
    target: Arc<Target>,
    closing: bool,
}

impl Reset {
    fn pending(&self, target: &Arc<Target>) -> bool {
        self.closing && Arc::ptr_eq(&self.target, target)
    }
}

#[derive(Debug, PartialEq, Eq)]
enum Gap {
    Waiting,
    Missing(ConnectionId),
}

impl Gap {
    fn resolve(ready: bool, listed: bool, unsent: bool, owner: ConnectionId) -> Option<Self> {
        if listed || unsent {
            None
        } else if !ready {
            Some(Self::Waiting)
        } else {
            Some(Self::Missing(owner))
        }
    }
}

#[derive(Clone)]
struct Target {
    pane: Pane,
    project: String,
    owner: ConnectionId,
}

impl Target {
    fn restore(
        &self,
        nav: &Navigation,
        host: &str,
        state: &mut crate::profile::ServerState,
    ) -> bool {
        let Some(blank) = self.replacement(nav, host) else {
            return false;
        };
        if let Some(layout) = state.layouts.get_mut(&blank.workspace)
            && layout
                .tabs
                .iter()
                .rev()
                .skip(1)
                .any(|tab| tab.contains(&blank.id))
        {
            let order = layout
                .tabs
                .iter()
                .map(|tab| layout.tab_id(tab).to_owned())
                .collect();
            let _ = layout.reorder(order);
        }
        state.local_tabs.push(blank);
        true
    }

    fn capture(nav: &Navigation, pane: &Pane, host: &str, owner: ConnectionId) -> Option<Self> {
        pane.session_id()?.parse::<uuid::Uuid>().ok()?;
        pane.id.parse::<uuid::Uuid>().ok()?;
        let ws = nav.workspace(&pane.workspace_id)?;
        let target = Self {
            pane: pane.clone(),
            project: ws.project_id.clone(),
            owner,
        };
        target.matches(nav, host, owner).then_some(target)
    }

    fn valid_workspace(&self, nav: &Navigation, host: &str) -> bool {
        nav.workspace(&self.pane.workspace_id).is_some_and(|ws| {
            ws.server_id == host
                && ws.project_id == self.project
                && nav
                    .project(&ws.project_id)
                    .is_some_and(|project| !project.is_bot)
                && closing::can_close(ws, &self.pane, &self.pane)
        })
    }

    fn matches(&self, nav: &Navigation, host: &str, owner: ConnectionId) -> bool {
        owner == self.owner
            && self.valid_workspace(nav, host)
            && nav.pane(&self.pane.id).is_some_and(|current| {
                current.revision == self.pane.revision
                    && nav
                        .workspace(&self.pane.workspace_id)
                        .is_some_and(|ws| closing::can_close(ws, &self.pane, current))
            })
    }

    fn replacement(&self, nav: &Navigation, host: &str) -> Option<LocalTab> {
        (self.valid_workspace(nav, host) && nav.pane(&self.pane.id).is_none()).then(|| LocalTab {
            workspace: self.pane.workspace_id.clone(),
            id: self.pane.id.clone(),
            subagent: None,
        })
    }
}

fn missing_response(result: &anyhow::Result<Value>) -> bool {
    result.as_ref().is_err_and(|error| {
        error
            .downcast_ref::<ServerError>()
            .is_some_and(|server| server.status.as_u16() == 404)
    })
}

impl Desk {
    fn gap(&self, pane: &Pane, cx: &App) -> Option<Gap> {
        let session = pane.session_id()?;
        if self.client.is_runner()
            || self.bot_pages.pane(&pane.id).is_some()
            || matches!(self.views.get(&pane.id), Some(Content::New(_)))
        {
            return None;
        }
        let Some(client) = self.session_client(pane.resource_server_id.as_deref()) else {
            return Some(Gap::Waiting);
        };
        let connection = client.connection_id();
        let peer = self.peer(connection);
        let owner = if connection == self.client.connection_id() {
            self
        } else {
            let Some(peer) = &peer else {
                return Some(Gap::Waiting);
            };
            peer.read(cx)
        };
        if owner.client.is_runner() {
            return None;
        }
        let listed = owner.nav.session(session).is_some();
        let ready = !self.loading
            && self.offline.is_none()
            && !owner.loading
            && owner.offline.is_none()
            && owner.client.connection_id() == connection;
        let unsent = !listed && self.tab_has_work(owner, pane, session, cx);
        Gap::resolve(ready, listed, unsent, connection)
    }

    fn tab_has_work(&self, owner: &Desk, pane: &Pane, session: &str, cx: &App) -> bool {
        let drafts = &self.profile.read(cx).drafts;
        let key = owner.owner.chat_storage();
        let side = crate::drafts::side_storage(&self.owner, &pane.workspace_id);
        matches!(self.views.get(&pane.id), Some(Content::Chat(_, chat)) if chat.read(cx).has_unsent_work(cx))
            || drafts.launcher(&side, Some(&pane.id)).is_some()
            || drafts.has_outbox(&key, owner.machine.machine_id.as_deref(), session)
            || drafts.chat(&key, session).is_some()
            || self
                .pending_at(&pane.workspace_id, Some(session), cx)
                .is_some()
    }

    pub(in crate::desk) fn unavailable_chat(&self, pane: &Pane, cx: &App) -> bool {
        self.gap(pane, cx).is_some()
    }

    pub(in crate::desk) fn reconcile_guest_tabs(
        &mut self,
        connection: ConnectionId,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(machine) = self.machine_for(connection) else {
            return;
        };
        let Some(tree) = self.layout().and_then(crate::layout::Layout::active) else {
            return;
        };
        let mut leaves = Vec::new();
        tree.leaves(&mut leaves);
        let changed = leaves
            .into_iter()
            .filter_map(|id| self.displayed_pane(id))
            .any(|pane| {
                pane.resource_server_id.as_deref() == Some(&machine.id)
                    && pane.session_id().is_some()
                    && self.needs_view(&pane.id) != self.unavailable_chat(pane, cx)
            });
        if changed {
            self.show(false, window, cx);
        }
    }

    pub(in crate::desk) fn chat_recovery(
        &self,
        id: &str,
        cx: &Context<Self>,
    ) -> Option<gpui::AnyElement> {
        use desktop_ui::{column, muted};
        use gpui::{prelude::*, px};
        use gpui_component::{Disableable, Sizable, button::Button};
        let pane = self.nav.pane(id)?;
        let (message, target) = match self.gap(pane, cx)? {
            Gap::Waiting => ("Connect to the machine that hosts this chat.", None),
            Gap::Missing(owner) => (
                "This chat no longer exists",
                Target::capture(&self.nav, pane, &self.machine.id, owner),
            ),
        };
        Some(
            column()
                .size_full()
                .items_center()
                .justify_center()
                .gap(px(12.))
                .px(px(24.))
                .child(muted(message, cx))
                .when_some(target, |row, target| {
                    let busy = self
                        .resetting_tab
                        .as_ref()
                        .is_some_and(|tab| tab.target.pane.id == id);
                    row.child(
                        Button::new(format!("reset-tab-{id}"))
                            .small()
                            .outline()
                            .label("Reset Tab")
                            .loading(busy)
                            .disabled(self.resetting_tab.is_some())
                            .on_click(cx.listener(move |this, _, window, cx| {
                                this.reset_chat_tab(target.clone(), window, cx)
                            })),
                    )
                })
                .into_any_element(),
        )
    }

    pub(in crate::desk) fn finish_tab_removal(&mut self, cx: &mut Context<Self>) {
        if let Some(reset) = &self.resetting_tab
            && reset.closing
            && reset
                .target
                .restore(&self.nav, &self.machine.id, &mut self.state)
        {
            self.resetting_tab = None;
            self.save(cx);
        }
    }
}
