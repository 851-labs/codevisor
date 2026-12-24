use crate::{Client, segment};
use anyhow::Result;
use serde::{Deserialize, Deserializer};
use serde_json::Value;
use std::borrow::Cow;

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq)]
#[serde(from = "Value")]
pub struct Git {
    pub branch: Option<String>,
    pub detached_head: Option<String>,
    pub pull_request: Option<PullRequest>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PullRequest {
    pub number: u64,
    pub state: PullRequestState,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub is_draft: bool,
    #[serde(default, deserialize_with = "checks")]
    pub checks: PullRequestChecks,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum PullRequestState {
    Open,
    Closed,
    Merged,
}

impl PullRequestState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Open => "open",
            Self::Closed => "closed",
            Self::Merged => "merged",
        }
    }
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum PullRequestChecks {
    Passing,
    Failing,
    Pending,
    #[default]
    #[serde(other)]
    None,
}

impl PullRequestChecks {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Passing => "passing",
            Self::Failing => "failing",
            Self::Pending => "pending",
            Self::None => "none",
        }
    }
}

impl Git {
    pub fn head(&self) -> Option<Cow<'_, str>> {
        if let Some(branch) = &self.branch {
            return Some(Cow::Borrowed(branch));
        }
        self.detached_head
            .as_ref()
            .map(|commit| Cow::Owned(format!("{commit} (detached)")))
    }
}

impl From<Value> for Git {
    fn from(value: Value) -> Self {
        let branch = value
            .get("branch")
            .and_then(Value::as_str)
            .filter(|s| valid_branch(s));
        let detached_head = value
            .get("detachedHead")
            .and_then(Value::as_str)
            .filter(|s| (4..=64).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_hexdigit()));
        let pull_request = value
            .get("pullRequest")
            .and_then(|pr| PullRequest::deserialize(pr).ok())
            .filter(|pr| pr.number > 0);
        Self {
            branch: branch.map(str::to_owned),
            detached_head: detached_head.map(str::to_owned),
            pull_request,
        }
    }
}

fn checks<'de, D: Deserializer<'de>>(decoder: D) -> Result<PullRequestChecks, D::Error> {
    Ok(Option::<PullRequestChecks>::deserialize(decoder)?.unwrap_or_default())
}

fn valid_branch(branch: &str) -> bool {
    !branch.is_empty() && branch.trim() == branch && !branch.contains(char::is_control)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Refs {
    current_branch: Option<String>,
}

impl Client {
    pub async fn git_branch(&self, path: &str) -> Result<Option<String>> {
        let route = format!("/v1/fs/git/refs?path={}", segment(path));
        let refs = self.get::<Refs>(&route).await?;
        Ok(refs.current_branch.filter(|branch| valid_branch(branch)))
    }

    pub async fn git_pull_request(&self, path: &str) -> Result<Option<PullRequest>> {
        let route = format!("/v1/fs/git/pull-request?path={}", segment(path));
        Ok(self.get::<Git>(&route).await?.pull_request)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::navigation::Navigation;
    use serde_json::json;

    #[test]
    fn navigation_distinguishes_unreported_git_from_known_empty_and_detached_heads() {
        let mut nav = Navigation::default();
        for (cursor, git, expected) in [
            (1, Value::Null, None),
            (2, json!({"branch":null,"pullRequest":null}), Some(None)),
            (
                3,
                json!({"branch":null,"detachedHead":"e6a622bef"}),
                Some(Some("e6a622bef (detached)")),
            ),
            (
                4,
                json!({"branch":"topic","detachedHead":"e6a622bef"}),
                Some(Some("topic")),
            ),
            (
                5,
                json!({"branch":"\n","detachedHead":"not a commit"}),
                Some(None),
            ),
        ] {
            let mut row = json!({
                "id":"ws", "projectId":"project", "serverId":"host", "name":"Workspace",
                "handle":"ws", "isArchived":false, "createdAt":""
            });
            if !git.is_null() {
                row["git"] = git;
            }
            nav.apply(
                serde_json::from_value(json!({
                    "eventCursor":cursor, "workspaces":[row], "deleted":[],
                    "sessions":[], "panes":[], "checkouts":[], "projects":[]
                }))
                .unwrap(),
            );
            let record = nav.workspace("ws").unwrap().git.as_ref();
            assert_eq!(record.is_some(), expected.is_some());
            assert_eq!(record.and_then(Git::head).as_deref(), expected.flatten());
        }
    }

    #[test]
    fn malformed_pull_requests_do_not_erase_the_checkout_or_invent_an_open_badge() {
        for pr in [
            json!({"number":42,"state":"future"}),
            json!({"number":-1,"state":"open"}),
            json!({"number":0,"state":"open"}),
            json!({"number":42,"state":"open","isDraft":"false"}),
            json!(false),
        ] {
            let git: Git =
                serde_json::from_value(json!({"branch":"main","pullRequest":pr})).unwrap();
            assert_eq!(git.head().as_deref(), Some("main"));
            assert!(git.pull_request.is_none());
        }
    }

    #[test]
    fn legacy_and_new_check_values_preserve_the_draft_and_default_to_no_checks() {
        for checks in [
            None,
            Some(Value::Null),
            Some(json!("unknown")),
            Some(json!("none")),
        ] {
            let mut pr = json!({"number":19, "title":"Review", "state":"open", "isDraft":true});
            if let Some(value) = checks {
                pr["checks"] = value;
            }
            let git: Git = serde_json::from_value(json!({"pullRequest":pr})).unwrap();
            let request = git.pull_request.unwrap();
            assert_eq!((request.number, request.title.as_str()), (19, "Review"));
            assert!(request.is_draft);
            assert_eq!(request.state.as_str(), "open");
            assert_eq!(request.checks.as_str(), "none");
        }
    }
}
