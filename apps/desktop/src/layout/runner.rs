mod review;
use super::LocalTab;
use desktop_core::{
    Client,
    navigation::{Navigation, Pane},
};
use desktop_inspector::FilePane;
use review::RunnerReview;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

#[derive(Clone, Debug, Default, Serialize)]
#[serde(transparent)]
pub(crate) struct RunnerTabs(Vec<RunnerTab>);

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct RunnerTab {
    workspace: String,
    id: Uuid,
    content: RunnerContent,
    #[serde(skip)]
    revision: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum RunnerContent {
    File(String),
    Review(Option<RunnerReview>),
    Terminal,
}

impl<'de> Deserialize<'de> for RunnerTabs {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let Value::Array(items) = Value::deserialize(deserializer)? else {
            return Ok(Self::default());
        };
        let tabs = items
            .into_iter()
            .filter_map(|item| serde_json::from_value::<RunnerTab>(item).ok())
            .filter(RunnerTab::valid)
            .collect();
        Ok(Self(tabs))
    }
}

impl RunnerTabs {
    pub(crate) fn project(&mut self, client: &Client, nav: &mut Navigation) {
        if client.is_runner()
            && let Some(device) = client.runner_device()
        {
            self.project_for(device, nav);
        }
    }

    fn project_for(&mut self, device: &str, nav: &mut Navigation) {
        if self.0.is_empty() {
            return;
        }
        let projected: HashMap<_, _> = self.0.iter().map(|tab| (tab.id, tab)).collect();
        nav.panes.retain(|pane| {
            let id = pane.id.parse::<Uuid>().ok();
            id.and_then(|id| projected.get(&id))
                .is_none_or(|tab| !tab.matches(pane))
        });
        let mut ids: HashSet<Uuid> = nav.panes.iter().filter_map(|p| p.id.parse().ok()).collect();
        self.0.retain_mut(|tab| {
            if !tab.available(device, nav) || !ids.insert(tab.id) {
                return false;
            }
            tab.revision = tab.revision.max(1);
            true
        });
        nav.panes.extend(self.0.iter().map(RunnerTab::pane));
    }

    pub(crate) fn write(
        &mut self,
        device: &str,
        nav: &mut Navigation,
        workspace: &str,
        id: &str,
        content: RunnerContent,
        original: Option<&Pane>,
    ) -> Option<Pane> {
        let mut tab = RunnerTab {
            workspace: workspace.into(),
            id: id.parse().ok()?,
            content,
            revision: 1,
        };
        if tab.id.to_string() != id || !tab.valid() || !tab.available(device, nav) {
            return None;
        }
        let mut slots = nav
            .panes
            .iter_mut()
            .filter(|p| p.id.parse::<Uuid>().ok() == Some(tab.id));
        let slot = slots.next();
        if slots.next().is_some() {
            return None;
        }
        if let Some(before) = original {
            let current = slot?;
            if current != before || before.workspace_id != workspace {
                return None;
            }
            let saved = self.0.iter_mut().find(|saved| saved.matches(before))?;
            if !matches!(
                (&saved.content, &tab.content),
                (RunnerContent::File(_), RunnerContent::File(_))
                    | (RunnerContent::Review(_), RunnerContent::Review(_))
            ) {
                return None;
            }
            tab.revision = saved.revision.checked_add(1)?;
            *current = tab.pane();
            *saved = tab;
            return Some(current.clone());
        }
        if self.0.iter().any(|saved| saved.id == tab.id) {
            return None;
        }
        let pane = tab.pane();
        if let Some(blank) = slot {
            if blank.workspace_id != workspace || blank.id != id || !LocalTab::is_blank(blank) {
                return None;
            }
            *blank = pane.clone();
        } else {
            nav.panes.push(pane.clone());
        }
        self.0.push(tab);
        Some(pane)
    }

    pub(crate) fn owns(&self, pane: &Pane) -> bool {
        self.0.iter().any(|tab| tab.matches(pane))
    }

    pub(crate) fn remove(&mut self, nav: &mut Navigation, pane: &Pane) -> bool {
        let Some(index) = self.0.iter().position(|tab| tab.matches(pane)) else {
            return false;
        };
        let Some(current) = nav.panes.iter().position(|p| p == pane) else {
            return false;
        };
        if self.0[index].shell_in_use(nav, Some(current)) {
            return false;
        }
        self.0.remove(index);
        nav.panes.remove(current);
        true
    }
}

impl RunnerTab {
    fn valid(&self) -> bool {
        if self.id.is_nil()
            || self.workspace.trim().is_empty()
            || self.workspace.contains(char::is_control)
        {
            return false;
        }
        match &self.content {
            RunnerContent::File(path) => valid_path(path),
            RunnerContent::Review(Some(review)) => review.valid(),
            RunnerContent::Review(None) | RunnerContent::Terminal => true,
        }
    }

    fn available(&self, device: &str, nav: &Navigation) -> bool {
        let Some(ws) = nav.workspace(&self.workspace) else {
            return false;
        };
        ws.id == self.workspace
            && !ws.is_archived
            && ws.server_id == device
            && nav.directory(ws, None).is_some_and(valid_path)
            && !self.shell_in_use(nav, None)
    }

    fn shell_in_use(&self, nav: &Navigation, except: Option<usize>) -> bool {
        if !matches!(self.content, RunnerContent::Terminal) {
            return false;
        }
        let key = self.terminal_key();
        nav.panes.iter().enumerate().any(|(index, pane)| {
            Some(index) != except
                && pane.pane_type == "terminal"
                && pane
                    .resource_id
                    .as_deref()
                    .unwrap_or(&pane.id)
                    .eq_ignore_ascii_case(&key)
        })
    }

    fn terminal_key(&self) -> String {
        format!("desktop-runner:{}", self.id)
    }

    fn matches(&self, pane: &Pane) -> bool {
        self.revision != 0
            && pane.created_at.is_empty()
            && pane.id.parse::<Uuid>().ok() == Some(self.id)
            && self.pane() == *pane
    }

    fn pane(&self) -> Pane {
        let (kind, title, resource, metadata) = match &self.content {
            RunnerContent::File(path) => {
                ("file", FilePane::file_name(path), Some(path.clone()), None)
            }
            RunnerContent::Review(review) => {
                let metadata = review.as_ref().map(RunnerReview::metadata);
                ("review", "Changes".into(), None, metadata)
            }
            RunnerContent::Terminal => (
                "terminal",
                "Terminal".into(),
                Some(self.terminal_key()),
                None,
            ),
        };
        Pane {
            id: self.id.to_string(),
            workspace_id: self.workspace.clone(),
            provider_id: "codevisor".into(),
            pane_type: kind.into(),
            title,
            resource_kind: resource.as_ref().map(|_| kind.into()),
            resource_id: resource,
            resource_server_id: None,
            checkout_id: None,
            metadata,
            live_title: None,
            terminal_activity: None,
            position: None,
            revision: self.revision,
            created_at: String::new(),
        }
    }
}

fn valid_path(path: &str) -> bool {
    let Some(relative) = path.strip_prefix('/').or_else(|| path.strip_prefix("~/")) else {
        return false;
    };
    !path.contains(char::is_control)
        && (relative.is_empty()
            || relative
                .strip_suffix('/')
                .unwrap_or(relative)
                .split('/')
                .all(|part| !matches!(part, "" | "." | "..")))
}

#[cfg(test)]
mod tests {
    mod reviews;

    use super::RunnerContent::{File, Review, Terminal};
    use super::*;
    use crate::layout::{Direction, Layout, Subagent};
    use serde_json::json;

    const FIRST: &str = "60e3bade-d44c-47da-83f7-640d835f45ae";
    const SECOND: &str = "c553ef57-f36f-46eb-bc54-55107d93dd9e";
    const THIRD: &str = "6802109d-7f07-4948-b59a-9a289e54ac76";

    fn snapshot() -> Navigation {
        serde_json::from_value(json!({
            "eventCursor": 1, "projects": [], "checkouts": [],
            "workspaces": [{
                "id":"ws", "serverId":"host", "projectId":"project", "handle":"project",
                "name":"Project", "rootDirectory":"/repo", "isArchived":false,
                "mainSessionId":"chat", "createdAt":"2026-01-01"
            }],
            "sessions": [{
                "id":"chat", "projectId":"project", "workspaceId":"ws", "harnessId":"codex",
                "title":"Main", "createdAt":"2026-01-01"
            }],
            "panes": [{
                "id":"chat", "workspaceId":"ws", "providerId":"codevisor", "paneType":"chat",
                "title":"Main", "resourceKind":"session", "resourceId":"chat",
                "createdAt":"2026-01-01", "revision":1
            }]
        }))
        .unwrap()
    }

    #[test]
    fn converting_a_blank_and_retargeting_the_picker_preserves_its_split() {
        let mut nav = snapshot();
        let mut tabs = RunnerTabs::default();
        let mut local = vec![LocalTab {
            id: FIRST.into(),
            workspace: "ws".into(),
            subagent: None,
        }];
        LocalTab::project(&mut local, &mut nav);
        let mut layout = Layout::default();
        layout.reconcile(["chat"]);
        layout
            .add_local(&local[0], Some(("chat", Direction::Right)), true)
            .unwrap();

        let picker = tabs
            .write("host", &mut nav, "ws", FIRST, File("/repo/".into()), None)
            .unwrap();
        tabs.project_for("host", &mut nav);
        LocalTab::project(&mut local, &mut nav);
        assert!(local.is_empty());
        assert_eq!(picker.title, "Open File");

        let next = File("/repo/a #1.md".into());
        let doc = tabs
            .write("host", &mut nav, "ws", FIRST, next.clone(), Some(&picker))
            .unwrap();
        assert!(doc.revision > picker.revision);
        assert_eq!(doc.title, "a #1.md");
        assert!(
            tabs.write("host", &mut nav, "ws", FIRST, next.clone(), Some(&picker))
                .is_none()
        );
        assert!(!tabs.remove(&mut nav, &picker));
        nav = snapshot();
        tabs.project_for("host", &mut nav);
        layout.reconcile(nav.panes.iter().map(|p| p.id.as_str()));
        assert_eq!(layout.focus, FIRST);
        assert!(layout.active().unwrap().contains("chat"));
        assert_eq!(nav.pane(FIRST), Some(&doc));

        assert!(tabs.remove(&mut nav, &doc));
        assert!(
            tabs.write("host", &mut nav, "ws", FIRST, next, Some(&doc))
                .is_none()
        );
        tabs.project_for("host", &mut nav);
        assert_eq!(nav.panes, snapshot().panes);
    }

    #[test]
    fn restored_reviews_and_terminals_use_the_workspace_directory_and_only_their_own_resources() {
        let mut nav = snapshot();
        let mut tabs: RunnerTabs = serde_json::from_value(json!([
            {"workspace":"ws","id":FIRST,"content":{"review":"/repo/src/lib.rs"}},
            {"workspace":"ws","id":SECOND,"content":{"review":null}}
        ]))
        .unwrap();
        let shell = tabs
            .write("host", &mut nav, "ws", THIRD, Terminal, None)
            .unwrap();
        let saved = serde_json::to_value(tabs).unwrap();
        assert_eq!(
            saved[2],
            json!({"workspace":"ws","id":THIRD,"content":"terminal"})
        );
        let mut restored: RunnerTabs = serde_json::from_value(saved).unwrap();
        let mut fresh = snapshot();
        let regular = Client::new("http://127.0.0.1:3000", None).unwrap();
        restored.project(&regular, &mut fresh);
        assert_eq!(fresh.panes, snapshot().panes);
        restored.project_for("host", &mut fresh);
        restored.project_for("host", &mut fresh);

        assert_eq!(fresh.panes.len(), 4);
        let review = fresh.pane(FIRST).unwrap();
        assert_eq!(review.pane_type, "review");
        assert_eq!(review.provider_id, "codevisor");
        assert_eq!(review.resource_id, None);
        assert_eq!(
            serde_json::from_str::<Value>(review.metadata.as_deref().unwrap()).unwrap(),
            json!({"schemaVersion":1, "path":"/repo/src/lib.rs"})
        );
        assert_eq!(fresh.pane(SECOND).unwrap().metadata, None);
        assert_eq!(fresh.pane(THIRD), Some(&shell));
        assert_eq!(shell.resource_kind.as_deref(), Some("terminal"));
        assert_eq!(shell.resource_id, Some(format!("desktop-runner:{THIRD}")));
        assert_eq!(shell.metadata, None);
        assert_eq!(
            fresh.directory(&fresh.workspaces[0], Some(&shell)),
            Some("/repo")
        );
        assert!(restored.remove(&mut fresh, &shell));
        restored.project_for("host", &mut fresh);
        assert!(fresh.pane(THIRD).is_none());
        assert!(fresh.pane(FIRST).is_some());
    }

    #[test]
    fn corrupt_or_unsupported_descriptors_cannot_supply_requests_or_displace_valid_tabs() {
        let mut rows = vec![
            json!({"workspace":"ws","id":"bad","content":"terminal"}),
            json!({"workspace":"missing","id":SECOND,"content":"terminal"}),
            json!({"workspace":"ws","id":SECOND,"content":"terminal","command":"ignored"}),
            json!({"workspace":"ws","id":SECOND,"content":"terminal","resourceId":"chat"}),
        ];
        for content in [
            json!("browser"),
            json!({"chat":"chat"}),
            json!({"terminal":{"args":["ignored"]}}),
            json!({"review":{"schemaVersion":1,"path":"/repo/a","command":"ignored"}}),
            json!({"file":"https://attachments.codevisor.invalid/id"}),
            json!({"file":"/repo/../other"}),
            json!({"review":"/repo/\u{0}"}),
            json!({"file":""}),
            json!({"file":"relative"}),
        ] {
            rows.push(json!({"workspace":"ws","id":SECOND,"content":content}));
        }
        rows.push(json!({"workspace":"ws","id":FIRST,"content":{"file":"/repo/readme"}}));
        rows.push(json!({"workspace":"ws","id":FIRST.to_uppercase(),"content":"terminal"}));
        let mut tabs: RunnerTabs = serde_json::from_value(Value::Array(rows)).unwrap();
        let mut nav = snapshot();
        tabs.project_for("host", &mut nav);
        assert_eq!(nav.panes.len(), 2);
        assert_eq!(
            nav.pane(FIRST).unwrap().resource_id.as_deref(),
            Some("/repo/readme")
        );
        assert!(nav.pane(SECOND).is_none());
    }

    #[test]
    fn server_replacements_and_shared_terminal_keys_win_without_becoming_close_targets() {
        let mut nav = snapshot();
        let mut tabs = RunnerTabs::default();
        let file = tabs
            .write("host", &mut nav, "ws", FIRST, File("/repo/a".into()), None)
            .unwrap();
        let shell = tabs
            .write("host", &mut nav, "ws", SECOND, Terminal, None)
            .unwrap();
        let mut remote = file.clone();
        remote.created_at = "2026-02-01".into();
        let mut shared = shell.clone();
        shared.id = THIRD.into();
        shared.resource_id = shell.resource_id.as_ref().map(|key| key.to_uppercase());
        nav.panes.extend([remote.clone(), shared.clone()]);
        assert!(!tabs.remove(&mut nav, &shell));
        tabs.project_for("host", &mut nav);
        assert_eq!(nav.panes[0].session_id(), Some("chat"));
        assert_eq!(nav.panes[1..], [remote.clone(), shared.clone()]);
        for pane in [file, remote, shell, shared] {
            assert!(!tabs.remove(&mut nav, &pane));
        }
        assert!(
            tabs.write("host", &mut nav, "ws", FIRST, Terminal, None)
                .is_none()
        );
        assert!(
            tabs.write("host", &mut nav, "ws", SECOND, Terminal, None)
                .is_none()
        );
        nav = snapshot();
        tabs.project_for("host", &mut nav);
        assert_eq!(nav.panes.len(), 1);
    }

    #[test]
    fn subagents_and_foreign_or_archived_workspaces_cannot_be_converted() {
        let mut nav = snapshot();
        let mut local = vec![LocalTab {
            id: FIRST.into(),
            workspace: "ws".into(),
            subagent: Some(Subagent {
                parent: "chat".into(),
                server: None,
                tool_call_id: "tool".into(),
                task_id: None,
                title: "Details".into(),
            }),
        }];
        LocalTab::project(&mut local, &mut nav);
        let mut tabs = RunnerTabs::default();
        assert!(
            tabs.write("host", &mut nav, "ws", FIRST, Terminal, None)
                .is_none()
        );
        assert!(LocalTab::is_subagent(nav.pane(FIRST).unwrap()));
        assert!(
            tabs.write("guest", &mut nav, "ws", SECOND, Terminal, None)
                .is_none()
        );
        tabs.write("host", &mut nav, "ws", SECOND, Terminal, None)
            .unwrap();
        nav.workspaces[0].is_archived = true;
        tabs.project_for("host", &mut nav);
        assert!(nav.pane(SECOND).is_none());
        assert!(
            tabs.write("host", &mut nav, "ws", SECOND, Terminal, None)
                .is_none()
        );
    }
}
