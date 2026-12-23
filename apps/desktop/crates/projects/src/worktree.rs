use std::time::Duration;

use anyhow::{Result, bail, ensure};
use desktop_core::{Client, segment};
use serde::Deserialize;
use serde_json::json;
use tokio::time::sleep;

use crate::Selection;

/// Resolve the first send's worktree name. The server keys setup by `id`,
/// so retries with the same ID resume that checkout. A project-directory
/// selection always returns immediately without contacting the server.
pub async fn prepare(client: &Client, selection: &Selection, id: &str) -> Result<Option<String>> {
    if !selection.new_worktree {
        return Ok(None);
    }
    ensure!(
        valid_id(id) && valid_id(&selection.id),
        "Missing or invalid worktree or project ID."
    );

    let setups = format!("/v1/projects/{}/worktree-setups", segment(&selection.id));
    let status = format!("{setups}/{}", segment(id));
    let mut setup: Setup = client.post(&setups, &json!({ "id": id })).await?;

    loop {
        if let Some(name) = setup.outcome(&selection.id, id)? {
            return Ok(Some(name));
        }
        sleep(Duration::from_millis(350)).await;
        setup = client.get(&status).await?;
    }
}

fn valid_id(id: &str) -> bool {
    !matches!(id.trim(), "" | "." | "..")
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Setup {
    worktree_id: String,
    #[serde(flatten)]
    state: State,
}

#[derive(Deserialize)]
#[serde(tag = "state", rename_all = "camelCase")]
enum State {
    Running,
    Failed { message: Option<String> },
    Completed { worktree: Worktree },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Worktree {
    id: String,
    project_id: String,
    name: String,
}

impl Setup {
    fn outcome(self, project: &str, id: &str) -> Result<Option<String>> {
        ensure!(
            self.worktree_id.eq_ignore_ascii_case(id),
            "Received another worktree's setup status."
        );
        match self.state {
            State::Running => Ok(None),
            State::Failed { message } => {
                bail!(
                    "{}",
                    message
                        .as_deref()
                        .filter(|m| !m.trim().is_empty())
                        .unwrap_or("Could not create the worktree.")
                )
            }
            State::Completed { worktree } => {
                ensure!(
                    worktree.id.eq_ignore_ascii_case(id)
                        && worktree.project_id.eq_ignore_ascii_case(project)
                        && !worktree.name.trim().is_empty(),
                    "The server returned an unexpected worktree."
                );
                Ok(Some(worktree.name))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn directory_sends_do_not_require_a_server_or_worktree_id() {
        let client = Client::new("http://localhost:0", None).unwrap();
        let project = Selection {
            id: "project".into(),
            name: "project".into(),
            new_worktree: false,
        };
        assert_eq!(prepare(&client, &project, "").await.unwrap(), None);
    }

    #[test]
    fn setup_only_yields_the_servers_final_worktree_name() {
        let result = |body| {
            serde_json::from_value::<Setup>(body)
                .unwrap()
                .outcome("p", "wt")
        };
        let running = json!({ "worktreeId": "wt", "state": "running" });
        assert_eq!(result(running).unwrap(), None);

        let failed = json!({ "worktreeId": "wt", "state": "failed", "message": "Base missing" });
        assert_eq!(result(failed).unwrap_err().to_string(), "Base missing");

        let completed = json!({
            "worktreeId": "WT", "state": "completed",
            "worktree": { "id": "wt", "projectId": "P", "name": "prawn-2", "branch": "codevisor/prawn-2" }
        });
        assert_eq!(
            result(completed.clone()).unwrap().as_deref(),
            Some("prawn-2")
        );

        for field in [
            "/worktreeId",
            "/worktree/id",
            "/worktree/projectId",
            "/worktree/name",
        ] {
            let mut mismatch = completed.clone();
            *mismatch.pointer_mut(field).unwrap() = json!("");
            assert!(result(mismatch).is_err(), "{field}");
        }
    }
}
