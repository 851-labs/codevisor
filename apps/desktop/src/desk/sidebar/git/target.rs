use super::Desk;
use crate::desk::panels::Side;
use desktop_core::{
    ConnectionId,
    navigation::{Git, Machine, Navigation, Project, Workspace},
};
use desktop_inspector::FilePane;
use gpui::App;

pub(super) enum Source<'a> {
    Embedded(&'a Git),
    Lookup(Target),
}

#[derive(Clone, Debug, Eq, Hash, PartialEq)]
pub(super) struct Target {
    connection: ConnectionId,
    pub path: String,
    server: String,
    workspace: String,
    created_at: String,
    project: String,
    checkout: Option<String>,
}

impl<'a> Source<'a> {
    pub fn for_row(owner: &'a Desk, ws: &'a Workspace) -> Option<Self> {
        let source = Self::resolve(
            owner.client.connection_id(),
            &owner.machine,
            owner.client.runner_device(),
            &owner.nav,
            ws,
        )?;
        (matches!(source, Self::Embedded(_)) || owner.git_connected()).then_some(source)
    }

    fn resolve(
        connection: ConnectionId,
        machine: &Machine,
        runner: Option<&str>,
        nav: &'a Navigation,
        ws: &'a Workspace,
    ) -> Option<Self> {
        if ws.server_id != machine.id {
            return None;
        }
        if let Some(git) = &ws.git {
            return Some(Self::Embedded(git));
        }
        let root = ws.root_directory.as_deref()?;
        if ws.is_archived || !valid_root(root, &machine.platform) {
            return None;
        }
        let project = nav.project(&ws.project_id)?;
        if project.is_bot || project.is_scratch {
            return None;
        }
        if let Some(device) = runner {
            let sandbox = Project::runner_checkout(&nav.projects, device).ok()?;
            if device != ws.server_id
                || ws.project_id != sandbox.id
                || ws.default_checkout_id.is_some()
                || root != sandbox.locations[0].folder_path
            {
                return None;
            }
        }
        if let Some(id) = &ws.default_checkout_id {
            let mut matches = nav
                .checkouts
                .iter()
                .filter(|c| c.id.eq_ignore_ascii_case(id));
            let item = matches.next()?;
            if id.trim().is_empty()
                || matches.next().is_some()
                || !item.belongs_to(&ws.server_id, &ws.project_id)
                || !FilePane::same_path(&item.path, root)
            {
                return None;
            }
            if let Some(git) = &item.git {
                return Some(Self::Embedded(git));
            }
        }
        Some(Self::Lookup(Target {
            connection,
            path: root.to_owned(),
            server: ws.server_id.clone(),
            workspace: ws.id.clone(),
            created_at: ws.created_at.clone(),
            project: ws.project_id.clone(),
            checkout: ws.default_checkout_id.clone(),
        }))
    }

    fn into_target(self) -> Option<Target> {
        match self {
            Self::Embedded(_) => None,
            Self::Lookup(key) => Some(key),
        }
    }
}

impl Target {
    pub fn owner<'a>(&self, desk: &'a Desk, cx: &'a App) -> Option<&'a Desk> {
        let owner = desk.sidebar_desk(self.connection, cx)?;
        let ws = owner.nav.workspace(&self.workspace)?;
        (Source::for_row(owner, ws)?.into_target().as_ref() == Some(self)).then_some(owner)
    }
}

impl Desk {
    fn git_connected(&self) -> bool {
        !self.loading
            && self.offline.is_none()
            && (!self.client.is_relayed() || self.routes.approved(&self.machine.id, &self.client))
            && self.client.machine_scope(&self.machine).is_some()
    }

    pub(super) fn git_visible(&self) -> bool {
        self.visible
            && self.bots.is_none()
            && self.panels.visible(Side::Sidebar, &self.state)
            && self.git_connected()
    }
}

fn valid_root(root: &str, platform: &str) -> bool {
    if root.trim() != root || root.contains(char::is_control) {
        return false;
    }
    let windows = platform == "win32";
    if windows {
        if !matches!(root.as_bytes(), [drive, b':', b'/' | b'\\', ..] if drive.is_ascii_alphabetic())
        {
            return false;
        }
    } else if !root.starts_with('/') || root.starts_with("//") {
        return false;
    }
    !root
        .split(|c| c == '/' || windows && c == '\\')
        .any(|part| matches!(part, "." | ".."))
}

#[cfg(test)]
mod tests {
    use super::super::{Details, GitState, Task};
    use super::*;
    use crate::desk::sidebar::groups::tests::connection;
    use serde_json::json;
    use std::time::Instant;

    const PROJECT: &str = "00000000-0000-0000-0000-00000000000a";

    fn fixture() -> (Machine, Navigation) {
        let machine = serde_json::from_value(json!({
            "id":"host", "platform":"linux", "name":"Host", "version":"1"
        }))
        .unwrap();
        let nav = serde_json::from_value(json!({
            "eventCursor":0, "panes":[], "sessions":[], "checkouts":[],
            "projects":[{"id":PROJECT,"name":"Repo","locations":[{"serverId":"host","folderPath":"/repo"}]}],
            "workspaces":[{
                "id":"workspace", "serverId":"host", "projectId":PROJECT, "rootDirectory":"/repo",
                "name":"Name", "handle":"handle", "createdAt":"created", "isArchived":false
            }]
        })).unwrap();
        (machine, nav)
    }

    #[test]
    fn only_the_current_runner_checkout_can_supply_a_fallback() {
        let (machine, mut nav) = fixture();
        let id = connection();
        let target = |nav: &Navigation| {
            Source::resolve(id, &machine, Some("host"), nav, &nav.workspaces[0])
                .and_then(Source::into_target)
        };
        assert_eq!(target(&nav).unwrap().path, "/repo");
        nav.workspaces[0].root_directory = None;
        assert!(target(&nav).is_none());
        nav.workspaces[0].root_directory = Some("/other".into());
        assert!(target(&nav).is_none());
        nav.workspaces[0].root_directory = Some("/repo".into());
        nav.projects[0].locations[0].server_id = "peer".into();
        assert!(target(&nav).is_none());
    }

    #[test]
    fn reported_git_archives_and_stale_checkout_records_cannot_request_reads() {
        let (machine, mut nav) = fixture();
        let id = connection();
        let target = |nav: &Navigation| {
            Source::resolve(id, &machine, None, nav, &nav.workspaces[0])
                .and_then(Source::into_target)
        };
        assert!(target(&nav).is_some());
        nav.workspaces[0].git = Some(Git::default());
        assert!(target(&nav).is_none());
        nav.workspaces[0].git = None;
        nav.workspaces[0].is_archived = true;
        assert!(target(&nav).is_none());
        nav.workspaces[0].is_archived = false;
        nav.workspaces[0].default_checkout_id = Some("main".into());
        assert!(target(&nav).is_none());
        nav.checkouts.push(
            serde_json::from_value(json!({
                "id":"main", "serverId":"host", "projectId":PROJECT, "path":"/repo"
            }))
            .unwrap(),
        );
        assert!(target(&nav).is_some());
        nav.checkouts[0].git = Some(Git::from(json!({"branch":"checked-out"})));
        assert!(target(&nav).is_none());
        let source =
            |nav: &Navigation| match Source::resolve(id, &machine, None, nav, &nav.workspaces[0]) {
                Some(Source::Embedded(git)) => git.branch.clone(),
                _ => None,
            };
        assert_eq!(source(&nav).as_deref(), Some("checked-out"));
        nav.workspaces[0].git = Some(Git::from(json!({"branch":"reported"})));
        assert_eq!(source(&nav).as_deref(), Some("reported"));
        nav.workspaces[0].git = None;
        for (field, value) in [
            ("path", "/other"),
            ("retiredAt", "yesterday"),
            ("serverId", "peer"),
            ("projectId", "wrong"),
        ] {
            let mut changed = nav.clone();
            let mut checkout = json!({"id":"main", "path":"/repo"});
            checkout[field] = json!(value);
            changed.checkouts[0] = serde_json::from_value(checkout).unwrap();
            assert!(target(&changed).is_none(), "{field}");
        }
    }

    #[test]
    fn roots_must_be_absolute_on_the_owner_without_dot_segments_or_control_characters() {
        let (mut machine, nav) = fixture();
        let id = connection();
        let mut row = nav.workspaces[0].clone();
        for (platform, root, eligible) in [
            ("linux", "/repo with spaces/a+b", true),
            ("linux", "", false),
            ("linux", "relative", false),
            ("linux", "/repo/../other", false),
            ("linux", "/repo\n", false),
            ("win32", r"C:\Code\project", true),
            ("win32", r"C:\Code\..\other", false),
            ("win32", "C:relative", false),
        ] {
            machine.platform = platform.to_owned();
            row.root_directory = Some(root.to_owned());
            assert_eq!(
                Source::resolve(id, &machine, None, &nav, &row).is_some(),
                eligible,
                "{root}"
            );
        }
    }

    #[test]
    fn planning_uses_visible_connection_and_path_keys_and_never_requeues_in_flight_rows() {
        let (machine, nav) = fixture();
        let id = connection();
        let row = &nav.workspaces[0];
        let key = |id, ws: &Workspace| {
            Source::resolve(id, &machine, None, &nav, ws)
                .and_then(Source::into_target)
                .unwrap()
        };
        let original = key(id, row);
        let reconnected = key(connection(), row);
        let mut changed = row.clone();
        changed.root_directory = Some("/moved".into());
        let moved = key(id, &changed);
        changed.id = "another".into();
        let other = key(id, &changed);
        let now = Instant::now();
        let request = Details {
            branch: true,
            pull_request: true,
        };
        let mut state = GitState::default();
        state
            .cache
            .entry(original.clone())
            .or_default()
            .record(request, Git::default(), now);
        assert!(state.plan(request, now).is_empty());
        state.show(vec![
            original,
            reconnected.clone(),
            moved.clone(),
            other.clone(),
        ]);
        assert_eq!(
            state.plan(request, now),
            [(reconnected.clone(), request), (moved.clone(), request)]
        );
        state.pending.get_mut().insert(reconnected, Task::ready(()));
        assert_eq!(state.plan(request, now), [(moved.clone(), request)]);
        state
            .pending
            .get_mut()
            .insert(moved.clone(), Task::ready(()));
        assert!(state.plan(request, now).is_empty());
        state.show(vec![moved, other.clone()]);
        assert_eq!(state.plan(request, now), [(other, request)]);
    }
}
