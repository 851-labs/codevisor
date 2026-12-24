mod agent;
use super::data::{Checkout, Git, Workspace, WorkspaceData};
use crate::FilePane;
pub(super) use agent::AgentPlace;

pub(super) struct Place<'a> {
    pub workspace: Option<&'a Workspace>,
    pub checkout: Option<&'a Checkout>,
    pub git: Option<&'a Git>,
    pub another_checkout: bool,
}

impl<'a> Place<'a> {
    pub fn for_agent(mut self, agent: Option<&'a AgentPlace>) -> Self {
        if let Some(agent) = agent {
            self.another_checkout = !agent.in_workspace;
            self.git = if agent.in_workspace {
                agent.git.as_ref().or(self.git)
            } else {
                agent.git.as_ref()
            };
        }
        self
    }

    pub fn resolve(data: &'a WorkspaceData, workspace_id: &str, cwd: &str) -> Self {
        let workspace = data
            .catalog
            .workspaces
            .iter()
            .find(|w| w.id.eq_ignore_ascii_case(workspace_id));
        let checkout = workspace.and_then(|ws| {
            let mut matches = data.catalog.checkouts.iter().filter(|c| {
                c.belongs_to(&ws.server_id, &ws.project_id) && FilePane::same_path(&c.path, cwd)
            });
            let first = matches.next()?;
            matches.next().is_none().then_some(first)
        });
        let another_checkout = workspace.is_some_and(|ws| match ws.root_directory.as_deref() {
            Some(root) => !FilePane::same_path(root, cwd),
            None => checkout
                .zip(ws.default_checkout_id.as_ref())
                .is_some_and(|(c, id)| !c.id.eq_ignore_ascii_case(id)),
        });
        let focused = checkout.and_then(|c| c.git.as_ref());
        let git = if another_checkout {
            focused
        } else {
            data.git.as_ref().or(focused)
        };
        Self {
            workspace,
            checkout,
            git,
            another_checkout,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn workspace() -> WorkspaceData {
        WorkspaceData {
            catalog:serde_json::from_value(json!({
                "workspaces":[{"id":"ws","serverId":"host","projectId":"repo","name":"Review","rootDirectory":"/main","defaultCheckoutId":"default"}],
                "checkouts":[
                    {"id":"default","serverId":"host","projectId":"repo","path":"/main","git":{"branch":"previous"}},
                    {"id":"guest","serverId":"peer","projectId":"repo","path":"/feature","git":{"branch":"peer"}},
                    {"id":"side","serverId":"host","projectId":"repo","path":"/feature","worktreeName":"feature","git":{"branch":"topic"}}
                ]
            })).unwrap(),
            git:Some(Git::from(json!({"branch":"main","pullRequest":{"number":5,"state":"open"}}))),
            ..Default::default()
        }
    }

    #[test]
    fn main_change_summary_and_focused_checkout_do_not_share_a_branch_or_pull_request() {
        let data = workspace();
        let main = Place::resolve(&data, "ws", "/main");
        assert!(!main.another_checkout);
        assert_eq!(main.git.unwrap().branch.as_deref(), Some("main"));
        assert_eq!(main.git.unwrap().pull_request.as_ref().unwrap().number, 5);
        let side = Place::resolve(&data, "ws", "/feature");
        assert!(side.another_checkout);
        assert_eq!(side.checkout.unwrap().id, "side");
        assert_eq!(side.git.unwrap().branch.as_deref(), Some("topic"));
        assert!(side.git.unwrap().pull_request.is_none());
    }
    #[test]
    fn identical_paths_on_different_machines_never_show_the_host_pull_request() {
        let data = workspace();
        let agent = AgentPlace {
            machine: "guest".into(),
            ..Default::default()
        };
        let place = Place::resolve(&data, "ws", "/main").for_agent(Some(&agent));
        assert!(place.another_checkout);
        assert!(place.git.is_none());
        let local = AgentPlace {
            in_workspace: true,
            ..agent
        };
        let place = Place::resolve(&data, "ws", "/main").for_agent(Some(&local));
        assert!(!place.another_checkout);
        assert_eq!(place.git.unwrap().branch.as_deref(), Some("main"));
    }
    #[test]
    fn missing_or_retired_checkouts_do_not_display_the_main_pull_request() {
        let mut data = workspace();
        data.catalog.checkouts[2].retired_at = Some("retired".into());
        for cwd in ["/feature", "/missing"] {
            let place = Place::resolve(&data, "ws", cwd);
            assert!(place.another_checkout);
            assert!(place.checkout.is_none() && place.git.is_none());
        }
    }
}
