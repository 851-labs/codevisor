mod activity;
mod agent_checkout;
mod bot_helper;
mod git;
mod runner;

pub use activity::{AgentPaneStatus, TerminalActivity};
pub use agent_checkout::AgentCheckout;
pub use git::{Git, PullRequest, PullRequestChecks, PullRequestState};
use serde::Deserialize;
use std::collections::HashMap;

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Machine {
    pub machine_id: Option<String>,
    pub id: String,
    pub name: String,
    pub platform: String,
    pub version: String,
    #[serde(default)]
    pub features: Vec<String>,
}

impl Machine {
    pub fn supports(&self, feature: &str) -> bool {
        self.features.iter().any(|f| f == feature)
    }
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Navigation {
    pub event_cursor: u64,
    pub projects: Vec<Project>,
    pub sessions: Vec<Session>,
    pub workspaces: Vec<Workspace>,
    pub panes: Vec<Pane>,
    pub checkouts: Vec<Checkout>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub is_scratch: bool,
    #[serde(default)]
    pub is_bot: bool,
    pub repo_key: Option<String>,
    pub locations: Vec<Location>,
    pub default_run_location: Option<String>,
    pub worktree_base: Option<WorktreeBase>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct WorktreeBase {
    pub remote: String,
    pub branch: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Location {
    pub server_id: String,
    pub folder_path: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub id: String,
    pub server_id: Option<String>,
    pub project_id: String,
    pub title: String,
    pub workspace_id: Option<String>,
    pub harness_id: String,
    pub harness_account_id: Option<String>,
    pub agent_session_id: Option<String>,
    #[serde(default)]
    pub sidebar_state: String,
    pub sidebar_state_changed_at: Option<String>,
    #[serde(default)]
    pub is_archived: bool,
    pub worktree_name: Option<String>,
    pub cwd: Option<String>,
    pub checkout_id: Option<String>,
    pub latest_attention_sequence: Option<u64>,
    #[serde(default)]
    pub unread_count: u64,
    #[serde(default)]
    pub has_unread_error: bool,
    #[serde(default)]
    pub action_required: bool,
    pub created_by_agent_id: Option<String>,
    pub created_by_agent_machine_id: Option<String>,
    pub forked_from_agent_id: Option<String>,
    pub forked_from_agent_machine_id: Option<String>,
    #[serde(default)]
    pub is_detached: bool,
    pub created_at: String,
    pub updated_at: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Attention {
    pub unread: bool,
    pub sequence: u64,
}

impl Session {
    pub fn attention(&self) -> Option<Attention> {
        Some(Attention {
            unread: self.unread_count > 0
                || self.has_unread_error
                || self.sidebar_state == "unread",
            sequence: self.latest_attention_sequence?,
        })
    }
}

impl Attention {
    pub async fn toggle(self, session_id: &str, client: &crate::Client) -> anyhow::Result<()> {
        let path = format!("/v1/sessions/{}", crate::segment(session_id));
        anyhow::ensure!(
            self.unread || !client.is_runner(),
            "This sandbox doesn’t support marking chats unread."
        );
        let (action, body) = if self.unread {
            ("read", serde_json::json!({"throughSequence":self.sequence}))
        } else {
            ("unread", serde_json::json!({}))
        };
        client
            .post::<serde_json::Value>(&format!("{path}/{action}"), &body)
            .await?;
        Ok(())
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Workspace {
    pub id: String,
    pub server_id: String,
    pub project_id: String,
    pub name: String,
    pub handle: String,
    pub root_directory: Option<String>,
    pub is_archived: bool,
    pub archived_at: Option<String>,
    pub main_session_id: Option<String>,
    pub default_checkout_id: Option<String>,
    pub sidebar_position: Option<String>,
    pub sidebar_order_revision: Option<u64>,
    pub created_at: String,
    pub git: Option<Git>,
    #[serde(default)]
    pub labels: HashMap<String, String>,
}

impl Workspace {
    fn order_id(&self) -> impl Ord + '_ {
        uuid::Uuid::parse_str(&self.id).map_err(|_| self.id.as_str())
    }

    pub fn sidebar_order(&self, other: &Self) -> std::cmp::Ordering {
        ordered(&self.sidebar_position, &other.sidebar_position)
            .then_with(|| self.server_id.cmp(&other.server_id))
            .then_with(|| self.order_id().cmp(&other.order_id()))
    }

    pub fn archive_sort_key(&self) -> impl Ord + '_ {
        let timestamp = self.archived_at.as_deref().unwrap_or(&self.created_at);
        let instant = chrono::DateTime::parse_from_rfc3339(timestamp)
            .map(|date| date.naive_utc())
            .ok()
            .or_else(|| {
                timestamp
                    .parse::<chrono::NaiveDate>()
                    .ok()?
                    .and_hms_opt(0, 0, 0)
            });
        (std::cmp::Reverse(instant), instant.map(|_| self.order_id()))
    }
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Checkout {
    pub id: String,
    pub path: String,
    pub project_id: Option<String>,
    pub server_id: Option<String>,
    pub retired_at: Option<String>,
    pub worktree_name: Option<String>,
    pub git: Option<Git>,
}

impl Checkout {
    pub fn belongs_to(&self, server: &str, project: &str) -> bool {
        self.retired_at.is_none()
            && self
                .project_id
                .as_deref()
                .is_none_or(|id| id.eq_ignore_ascii_case(project))
            && self.server_id.as_deref().is_none_or(|id| id == server)
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Pane {
    pub id: String,
    pub workspace_id: String,
    pub provider_id: String,
    pub pane_type: String,
    pub title: String,
    pub resource_kind: Option<String>,
    pub resource_id: Option<String>,
    pub resource_server_id: Option<String>,
    pub checkout_id: Option<String>,
    pub metadata: Option<String>,
    pub live_title: Option<String>,
    #[serde(default, deserialize_with = "activity::terminal_activity")]
    pub terminal_activity: Option<TerminalActivity>,
    pub position: Option<String>,
    pub revision: u64,
    pub created_at: String,
}

impl Pane {
    pub fn session_id(&self) -> Option<&str> {
        if self.pane_type != "chat" || self.provider_id != "codevisor" {
            return None;
        }
        self.resource_id
            .as_deref()
            .filter(|_| self.resource_kind.as_deref() == Some("session"))
    }

    pub fn display_title(&self) -> &str {
        self.live_title
            .as_deref()
            .filter(|s| !s.is_empty())
            .unwrap_or(&self.title)
    }

    pub fn url(&self) -> Option<String> {
        let data = serde_json::from_str::<serde_json::Value>(self.metadata.as_ref()?).ok()?;
        Some(data.get("url")?.as_str()?.to_owned())
    }
}

impl Navigation {
    pub fn normalize(&mut self) {
        self.panes.retain(|p| {
            p.provider_id != "codevisor"
                || p.pane_type != "terminal"
                || !p
                    .metadata
                    .as_deref()
                    .and_then(|data| serde_json::from_str::<serde_json::Value>(data).ok())
                    .is_some_and(|v| v["attachOnly"] == true)
        });
        for ws in &mut self.workspaces {
            if !ws
                .sidebar_position
                .as_deref()
                .is_some_and(crate::sections::position::valid)
            {
                ws.sidebar_position =
                    Some(crate::sections::position::initial(&ws.created_at, &ws.id));
            }
        }
        self.workspaces.sort_by(Workspace::sidebar_order);
        self.panes.sort_by(|a, b| {
            ordered(&a.position, &b.position)
                .then_with(|| a.created_at.cmp(&b.created_at))
                .then_with(|| a.id.cmp(&b.id))
        });
    }

    pub fn workspace(&self, id: &str) -> Option<&Workspace> {
        self.workspaces
            .iter()
            .find(|workspace| workspace.id.eq_ignore_ascii_case(id))
    }

    pub fn session(&self, id: &str) -> Option<&Session> {
        self.sessions.iter().find(|s| s.id.eq_ignore_ascii_case(id))
    }

    pub fn project(&self, id: &str) -> Option<&Project> {
        self.projects
            .iter()
            .find(|project| project.id.eq_ignore_ascii_case(id))
    }

    pub fn pane(&self, id: &str) -> Option<&Pane> {
        self.panes
            .iter()
            .find(|pane| pane.id.eq_ignore_ascii_case(id))
    }

    pub fn panes_for<'a>(&'a self, workspace: &'a str) -> impl Iterator<Item = &'a Pane> {
        self.panes
            .iter()
            .filter(move |pane| pane.workspace_id.eq_ignore_ascii_case(workspace))
    }

    pub fn pane_title<'a>(&'a self, pane: &'a Pane) -> &'a str {
        let Some(id) = pane.session_id() else {
            return pane.display_title();
        };
        if let Some(workspace) = self.workspace(&pane.workspace_id)
            && workspace.main_session_id.as_deref() == Some(id)
        {
            return &workspace.name;
        }
        self.session(id)
            .map_or(&pane.title, |session| &session.title)
    }

    pub fn pane_for_session(&self, session_id: &str) -> Option<&Pane> {
        self.panes.iter().find(|p| {
            p.session_id()
                .is_some_and(|id| id.eq_ignore_ascii_case(session_id))
        })
    }

    pub fn main_session(&self, workspace: &Workspace) -> Option<&Session> {
        self.session(workspace.main_session_id.as_deref()?)
    }

    pub fn directory<'a>(
        &'a self,
        workspace: &'a Workspace,
        pane: Option<&Pane>,
    ) -> Option<&'a str> {
        let checkout_path = |checkout_id: &str| {
            self.checkouts
                .iter()
                .find(|item| item.id.eq_ignore_ascii_case(checkout_id))
                .map(|c| c.path.as_str())
        };
        pane.and_then(|p| p.checkout_id.as_deref())
            .and_then(checkout_path)
            .or_else(|| {
                pane.and_then(Pane::session_id)
                    .and_then(|id| self.session(id))?
                    .cwd
                    .as_deref()
            })
            .or_else(|| {
                workspace
                    .default_checkout_id
                    .as_deref()
                    .and_then(checkout_path)
            })
            .or(workspace.root_directory.as_deref())
            .or_else(|| self.main_session(workspace)?.cwd.as_deref())
            .or_else(|| {
                self.project(&workspace.project_id)?
                    .locations
                    .iter()
                    .find(|l| l.server_id.eq_ignore_ascii_case(&workspace.server_id))
                    .map(|l| l.folder_path.as_str())
            })
    }
}

fn ordered(a: &Option<String>, b: &Option<String>) -> std::cmp::Ordering {
    a.is_none().cmp(&b.is_none()).then(a.cmp(b))
}

#[cfg(test)]
mod restoration_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn workspace_position_ties_use_server_then_id_regardless_of_creation_time() {
        let mut nav = Navigation::default();
        let other_server = "00000000-0000-0000-0000-00000000000a";
        let lower = "00000000-0000-0000-0000-00000000000b";
        let higher = "00000000-0000-0000-0000-00000000000C";
        let earlier_position = "00000000-0000-0000-0000-00000000000d";
        for (id, server, position, day) in [
            (other_server, "second", "1111111111112", 4),
            (higher, "first", "1111111111112", 3),
            (lower, "first", "1111111111112", 2),
            (earlier_position, "second", "1111111111111", 1),
        ] {
            nav.workspaces.push(
                serde_json::from_value(json!({
                    "id": id, "serverId": server, "projectId": "project", "name": id,
                    "handle": id, "isArchived": false, "sidebarPosition": position,
                    "createdAt": format!("2026-01-0{day}T00:00:00Z")
                }))
                .unwrap(),
            );
        }

        nav.normalize();

        assert_eq!(
            nav.workspaces
                .iter()
                .map(|ws| ws.id.as_str())
                .collect::<Vec<_>>(),
            [earlier_position, lower, higher, other_server]
        );
    }

    #[test]
    fn legacy_attach_only_records_never_start_a_shell() {
        let mut nav = Navigation::default();
        for (id, provider, flag) in [
            ("old", "codevisor", true),
            ("shell", "codevisor", false),
            ("custom", "plugin", true),
        ] {
            nav.panes.push(serde_json::from_value(json!({
                "id":id,"workspaceId":"w","paneType":"terminal","providerId":provider,"revision":1,"createdAt":"","title":"Shell",
                "metadata":json!({"attachOnly":flag}).to_string()
            })).unwrap());
        }
        nav.normalize();
        assert_eq!(
            nav.panes.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(),
            ["custom", "shell"]
        );
    }
}
