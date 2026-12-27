use super::super::Inspector;
use desktop_core::{
    Client,
    navigation::{Git, Machine, Navigation},
};

#[derive(Default, PartialEq, Eq)]
pub(in crate::sidebar) struct AgentPlace {
    pub project: String,
    pub worktree: Option<String>,
    pub machine: String,
    pub git: Option<Git>,
    pub in_workspace: bool,
}

impl AgentPlace {
    fn resolve(
        machine: &Machine,
        nav: &Navigation,
        session: &str,
        root: &str,
        same_root: bool,
    ) -> Option<Self> {
        let directory = nav.agent_checkout(&machine.id, session)?;
        if root != directory.root {
            return None;
        }
        let chat = nav.session(session)?;
        let project = nav.project(&chat.project_id)?;
        let checkout = directory
            .id
            .and_then(|id| nav.checkouts.iter().find(|item| item.id == id));
        Some(Self {
            machine: machine.name.clone(),
            project: project.name.clone(),
            git: checkout.and_then(|item| item.git.clone()),
            worktree: checkout
                .and_then(|item| item.worktree_name.clone())
                .or_else(|| chat.worktree_name.clone()),
            in_workspace: same_root,
        })
    }
}

impl Inspector {
    pub fn set_agent_place(&mut self, source: Option<(&Machine, &Client, &Navigation)>) -> bool {
        let next = source
            .and_then(|(machine, client, nav)| {
                let id = client.connection_id();
                if id != self.clients.chat.connection_id()
                    || id != self.clients.files().connection_id()
                {
                    return None;
                }
                AgentPlace::resolve(
                    machine,
                    nav,
                    self.session_id.as_deref()?,
                    &self.files_root,
                    !self.clients.split() && self.cwd == self.files_root,
                )
            })
            .unwrap_or_default();
        if self.agent_place.as_ref() == Some(&next) {
            return false;
        }
        self.agent_place = Some(next);
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn details_and_git_follow_the_agent_files_even_with_the_same_root_on_a_peer() {
        let machine = Machine {
            id: "linux".into(),
            name: "Build".into(),
            machine_id: None,
            platform: "linux".into(),
            version: String::new(),
            icon: None,
            features: Vec::new(),
        };
        let mut nav: Navigation = serde_json::from_value(json!({
            "eventCursor":0, "workspaces":[], "panes":[],
            "projects":[{"id":"peer","name":"App","locations":[]}],
            "sessions":[{"id":"helper","serverId":"linux","projectId":"peer","title":"Fix","harnessId":"codex","createdAt":"","cwd":"/repo","checkoutId":"copy"}],
            "checkouts":[{"id":"copy","serverId":"linux","projectId":"peer","path":"/repo","git":{"branch":"review"}}]
        })).unwrap();
        let place = AgentPlace::resolve(&machine, &nav, "helper", "/repo", false).unwrap();
        assert_eq!(
            (place.machine.as_str(), place.project.as_str()),
            ("Build", "App")
        );
        assert_eq!(place.git.unwrap().branch.as_deref(), Some("review"));
        assert!(!place.in_workspace);
        assert!(AgentPlace::resolve(&machine, &nav, "helper", "/stale", false).is_none());
        nav.sessions[0].server_id = Some("host".into());
        assert!(AgentPlace::resolve(&machine, &nav, "helper", "/repo", false).is_none());
    }
}
