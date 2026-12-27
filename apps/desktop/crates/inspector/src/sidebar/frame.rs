use super::{Inspector, Tab, WorkspaceData};
use anyhow::{Result, bail, ensure};
use desktop_core::{Client, navigation::Workspace};
use gpui::{Task, Window};
use std::collections::{BTreeMap, HashMap};

impl Inspector {
    pub fn info_frame_ready(
        &self,
        client: &Client,
        workspace: &Workspace,
        session: Option<&str>,
        window: &Window,
    ) -> Result<bool> {
        ensure!(
            self.tab == Tab::Info && !self.collapsed.contains("Details"),
            "The inspector is not showing Info details."
        );
        ensure!(
            client.is_worktree_preview()
                && self.clients.workspace.connection_id() == client.connection_id()
                && !self.clients.split()
                && self.workspace_id == workspace.id
                && !workspace.is_archived
                && self.session_id.as_deref() == session
                && self.agent_place.is_none(),
            "The Info inspector no longer matches the selected worktree tab."
        );
        if !self
            .data
            .details_ready(client, workspace, session, &self.loading, &self.errors)?
        {
            return Ok(false);
        }
        Ok(self.focus.is_rendered(window)
            && self.offsets.get(&Tab::Info).is_some_and(|cards| {
                !cards
                    .bounds()
                    .intersect(&window.visual_viewport_bounds())
                    .is_empty()
            }))
    }
}

impl WorkspaceData {
    fn details_ready(
        &self,
        client: &Client,
        workspace: &Workspace,
        session: Option<&str>,
        loading: &HashMap<&'static str, Task<()>>,
        errors: &BTreeMap<&'static str, String>,
    ) -> Result<bool> {
        if let Some((key, _)) = errors.first_key_value() {
            bail!("Could not load {key} for the Info inspector.");
        }
        if !loading.is_empty() {
            return Ok(false);
        }
        ensure!(
            self.machine.as_ref().is_some_and(|machine| {
                machine.id == workspace.server_id
                    && client.matches_server(&machine.id, machine.machine_id.as_deref(), None)
            }),
            "The Info inspector machine does not match the verified worktree."
        );
        let mut matches = self
            .catalog
            .workspaces
            .iter()
            .filter(|item| item.id.eq_ignore_ascii_case(&workspace.id));
        ensure!(
            matches.next().is_some_and(|item| {
                item.server_id == workspace.server_id && item.project_id == workspace.project_id
            }) && matches.next().is_none(),
            "The inspected workspace is missing or changed."
        );
        ensure!(
            self.git.is_some()
                && self
                    .projects
                    .iter()
                    .any(|project| project.id == workspace.project_id),
            "Missing project or Git details in the Info inspector."
        );
        if session.is_some() {
            ensure!(
                self.session(session)
                    .is_some_and(|chat| chat.project_id == workspace.project_id),
                "Missing or mismatched chat in the Info inspector."
            );
        }
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{from_value, json};

    struct Preview {
        client: Client,
        workspace: Workspace,
        data: WorkspaceData,
        loading: HashMap<&'static str, Task<()>>,
        errors: BTreeMap<&'static str, String>,
    }

    impl Preview {
        fn loaded() -> Self {
            let client = Client::read_only_worktree(1375, 27, "boot".into()).unwrap();
            let machine = from_value(json!({
                "id":"dev", "machineId":"installation", "name":"Studio",
                "version":"1", "platform":"linux"
            }))
            .unwrap();
            client.bind_local(&machine).unwrap();
            let workspace = json!({
                "id":"ws", "projectId":"p", "serverId":"dev", "name":"Notes",
                "handle":"notes", "isArchived":false, "createdAt":"1"
            });
            let data = WorkspaceData {
                machine: Some(machine),
                catalog: from_value(json!({"workspaces":[workspace], "checkouts":[]})).unwrap(),
                projects: from_value(json!([{"id":"p", "name":"Garden"}])).unwrap(),
                sessions: from_value(json!([{"id":"chat","projectId":"p","harnessId":"test"}]))
                    .unwrap(),
                git: Some(Default::default()),
                ..Default::default()
            };
            Self {
                client,
                workspace: from_value(workspace).unwrap(),
                data,
                loading: HashMap::new(),
                errors: BTreeMap::new(),
            }
        }

        fn ready(&self, session: Option<&str>) -> Result<bool> {
            self.data.details_ready(
                &self.client,
                &self.workspace,
                session,
                &self.loading,
                &self.errors,
            )
        }
    }

    #[test]
    fn info_waits_for_size_even_on_refresh_but_accepts_a_completed_response_without_bytes() {
        let mut preview = Preview::loaded();
        for size in [None, Some(0), Some(4096)] {
            preview.data.size = size;
            preview.loading.insert("Size", Task::ready(()));
            assert!(!preview.ready(Some("chat")).unwrap());
            preview.loading.clear();
            assert!(preview.ready(Some("chat")).unwrap());
        }
        preview.errors.insert("Size", "offline".into());
        assert!(preview.ready(Some("chat")).is_err());
    }

    #[test]
    fn info_requires_the_verified_installation_and_the_current_workspace_details() {
        let mut preview = Preview::loaded();
        assert!(preview.ready(None).unwrap());
        assert!(preview.ready(Some("other")).is_err());
        preview.data.machine.as_mut().unwrap().machine_id = Some("replacement".into());
        assert!(preview.ready(None).is_err());

        let mut preview = Preview::loaded();
        preview.data.catalog.workspaces[0].server_id = "peer".into();
        assert!(preview.ready(None).is_err());
        preview.data.catalog.workspaces.clear();
        assert!(preview.ready(None).is_err());

        let mut preview = Preview::loaded();
        preview.data.projects.clear();
        preview.loading.insert("Projects", Task::ready(()));
        assert!(!preview.ready(None).unwrap());
        preview.loading.clear();
        assert!(preview.ready(None).is_err());
    }
}
