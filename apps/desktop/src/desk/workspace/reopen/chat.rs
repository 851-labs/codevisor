use super::{Layout, Pane, Target, mounted};
use desktop_core::navigation::{Navigation, Session, Workspace};

pub(super) struct Chat<'a> {
    server: &'a str,
    session: &'a str,
}

impl<'a> Chat<'a> {
    pub(super) fn new(pane: &'a Pane, host: &'a str) -> Option<Self> {
        let server = pane.resource_server_id.as_deref().unwrap_or(host);
        let session = pane.session_id()?;
        if server.trim().is_empty() || session.trim().is_empty() {
            return None;
        }
        Some(Self { server, session })
    }

    pub(super) fn live_session<'n>(
        &self,
        server: &str,
        owner: &'n Navigation,
    ) -> Option<&'n Session> {
        if self.server != server {
            return None;
        }
        let session = owner.session(self.session)?;
        if session.is_archived || session.server_id.as_deref().is_some_and(|id| id != server) {
            return None;
        }
        if let Some(id) = session.workspace_id.as_deref() {
            let home = owner.workspace(id)?;
            if home.is_archived || home.server_id != server {
                return None;
            }
        }
        Some(session)
    }

    pub(super) fn resolve<'p>(
        &self,
        workspace: &Workspace,
        layout: &Layout,
        nav: &Navigation,
        (server, owner): (&str, &Navigation),
        peers: impl IntoIterator<Item = (&'p str, &'p Navigation)>,
    ) -> Option<Target> {
        let session = self.live_session(server, owner)?;
        if nav.panes.iter().any(|pane| self.conflicts(pane)) {
            return mounted(workspace, layout, nav)
                .find(|pane| self.matches(pane, &workspace.server_id))
                .map(|pane| Target::Select(pane.id.clone()));
        }

        let guest = server != workspace.server_id;
        if guest && nav.session(self.session).is_some() {
            return None;
        }
        if session
            .workspace_id
            .as_deref()
            .is_some_and(|id| guest || !id.eq_ignore_ascii_case(&workspace.id))
        {
            return None;
        }
        if owner.workspaces.iter().any(|ws| {
            ws.main_session_id
                .as_deref()
                .is_some_and(|id| id.eq_ignore_ascii_case(self.session))
        }) {
            return None;
        }
        if peers
            .into_iter()
            .any(|(host, peer)| peer.panes.iter().any(|pane| self.matches(pane, host)))
        {
            return None;
        }
        Some(Target::Create)
    }

    pub(super) fn matches(&self, pane: &Pane, host: &str) -> bool {
        pane.resource_server_id.as_deref().unwrap_or(host) == self.server
            && pane
                .session_id()
                .is_some_and(|id| id.eq_ignore_ascii_case(self.session))
    }

    fn conflicts(&self, pane: &Pane) -> bool {
        pane.resource_kind.as_deref() == Some("session")
            && pane
                .resource_id
                .as_deref()
                .is_some_and(|id| id.eq_ignore_ascii_case(self.session))
    }
}
