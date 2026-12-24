use super::{
    Inspector,
    clients::Scope,
    data::{Catalog, Project, PullRequest, Session, WorkspaceData},
};
use crate::{git::Refs, paths};
use desktop_core::{Client, ServerError};
use gpui::Context;
use reqwest::StatusCode;
use serde::Deserialize;

#[derive(Deserialize)]
struct Navigation {
    #[serde(flatten)]
    catalog: Catalog,
    projects: Vec<Project>,
    sessions: Vec<Session>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Lookup {
    pull_request: Option<PullRequest>,
}

impl Navigation {
    fn apply(self, data: &mut WorkspaceData, shared: bool) {
        data.catalog = self.catalog;
        data.projects = self.projects;
        if shared {
            data.sessions = self.sessions;
        }
    }
}

impl Inspector {
    pub(super) fn load_runner_workspace(&mut self, shared: bool, cx: &mut Context<Self>) {
        self.request(
            Scope::Workspace,
            "Workspaces",
            cx,
            |client| async move { client.get::<Navigation>("/v1/navigation").await },
            move |this, navigation, _| navigation.apply(&mut this.data, shared),
        );
        if self.cwd.is_empty() {
            return;
        }
        let url = paths::fs("git/refs", &self.cwd);
        self.request(
            Scope::Workspace,
            "Git",
            cx,
            move |client| refs(client, url),
            |this, refs, cx| {
                this.loading.remove("Pull Request");
                if let Some(branch) = this.data.apply_refs(refs) {
                    this.load_runner_pull_request(branch, cx);
                }
            },
        );
    }

    fn load_runner_pull_request(&mut self, branch: String, cx: &mut Context<Self>) {
        let url = paths::fs("git/pull-request", &self.cwd);
        self.request(
            Scope::Workspace,
            "Pull Request",
            cx,
            move |client| async move {
                Ok(client
                    .get::<Lookup>(&url)
                    .await
                    .ok()
                    .and_then(|r| r.pull_request))
            },
            move |this, pr, _| this.data.apply_pull_request(&branch, pr),
        );
    }
}

async fn refs(client: Client, url: String) -> anyhow::Result<Option<Refs>> {
    match client.get::<Refs>(&url).await {
        Ok(refs) => Ok(Some(refs)),
        Err(error)
            if error
                .downcast_ref::<ServerError>()
                .is_some_and(|e| e.status == StatusCode::UNPROCESSABLE_ENTITY) =>
        {
            Ok(None)
        }
        Err(error) => Err(error),
    }
}

impl WorkspaceData {
    fn apply_refs(&mut self, refs: Option<Refs>) -> Option<String> {
        let Some(refs) = refs else {
            self.git = None;
            return None;
        };
        let git = self.git.get_or_insert_default();
        if git.branch != refs.current_branch {
            git.branch = refs.current_branch;
            git.pull_request = None;
        }
        git.branch.clone()
    }

    fn apply_pull_request(&mut self, branch: &str, pr: Option<PullRequest>) {
        if let Some(git) = &mut self.git
            && git.branch.as_deref() == Some(branch)
        {
            git.pull_request = pr;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{from_value, json};

    #[test]
    fn workspace_navigation_cannot_replace_another_clients_chat_with_the_same_id() {
        let navigation = || {
            from_value::<Navigation>(json!({
                "projects": [{"id":"project","name":"Repo"}],
                "workspaces": [{"id":"ws","name":"Workspace","projectId":"project"}],
                "checkouts": [],
                "sessions": [{"id":"abc","projectId":"project","harnessId":"codex"}],
                "panes": [{"providerId":"codevisor","paneType":"chat"}],
                "eventCursor": 3
            }))
            .unwrap()
        };
        let mut data = WorkspaceData {
            sessions: from_value(json!([
                {"id":"abc","projectId":"peer","harnessId":"other","usage":{"totalTokens":12}}
            ]))
            .unwrap(),
            ..WorkspaceData::default()
        };
        navigation().apply(&mut data, false);
        assert_eq!(data.catalog.workspaces[0].project_id, "project");
        assert_eq!(data.projects[0].name, "Repo");
        assert_eq!(data.session(Some("abc")).unwrap().harness_id, "other");
        assert_eq!(data.usage(Some("abc")).unwrap().total_tokens, Some(12.));
        navigation().apply(&mut data, true);
        assert_eq!(data.session(Some("abc")).unwrap().harness_id, "codex");
        assert!(data.usage(Some("abc")).is_none());
    }

    #[test]
    fn a_late_pull_request_cannot_follow_a_branch_change_or_a_detached_head() {
        let refs = |branch: Option<&str>| {
            from_value::<Refs>(json!({
                "currentBranch":branch, "defaultBase":"main", "branches":[]
            }))
            .unwrap()
        };
        let pr = || {
            from_value::<Lookup>(json!({
                "pullRequest":{
                    "number":12, "url":"https://example.org/pr/12", "title":"First",
                    "state":"open", "isDraft":false, "checks":"passing"
                }
            }))
            .unwrap()
            .pull_request
        };
        let mut data = WorkspaceData::default();
        let first = data.apply_refs(Some(refs(Some("first")))).unwrap();
        data.apply_pull_request(&first, pr());
        assert_eq!(
            data.git
                .as_ref()
                .unwrap()
                .pull_request
                .as_ref()
                .unwrap()
                .number,
            12
        );

        let second = data.apply_refs(Some(refs(Some("second")))).unwrap();
        data.apply_pull_request(&first, pr());
        let git = data.git.as_ref().unwrap();
        assert_eq!(git.head(), Some("second"));
        assert!(git.pull_request.is_none());

        assert!(data.apply_refs(Some(refs(None))).is_none());
        data.apply_pull_request(&second, pr());
        let detached = data.git.as_ref().unwrap();
        assert!(detached.head().is_none() && detached.pull_request.is_none());
        assert!(data.apply_refs(None).is_none());
        assert!(data.git.is_none());
    }
}
