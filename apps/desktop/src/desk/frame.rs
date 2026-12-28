mod archive;
mod bots;
mod conversation;
mod file;
mod find;
mod inspector;
mod new_tab;
mod open_image;
mod palette;
mod snapshot;
mod split;

use super::{Content, Desk, Destination, panels::Side};
use crate::startup::frame::{Frame, FrameFind, FrameOverlay, FramePalette, FrameStatus};
use anyhow::{Context as _, Result, ensure};
use desktop_chat::FrameDraft;
use desktop_core::navigation::{Navigation, Pane, Session, Workspace};
use file::file_destination;
use gpui::{App, Context, Window};
use gpui_component::WindowExt;
use snapshot::worktree_routes;
use uuid::Uuid;

impl Desk {
    pub(crate) const SIDEBAR_DOCK_WIDTH: u16 = Side::Sidebar.threshold();
    pub(crate) const INSPECTOR_DOCK_WIDTH: u16 = Side::Inspector.threshold();

    pub(crate) fn frame_ready(
        &mut self,
        spec: &Frame,
        draft: Option<&mut FrameDraft<'_>>,
        overlay: Option<&FrameOverlay>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<FrameStatus> {
        if let Some(overlay) = overlay {
            if !self.frame_overlay_visible(overlay, window, cx)? {
                return Ok(FrameStatus::Layout);
            }
        } else if spec.uses_snapshot() || (spec.wants_overlay() && self.visible) {
            ensure!(
                self.frame_unobscured(window, cx),
                "The requested view is obscured."
            );
        }
        if spec.uses_snapshot() {
            self.verify_frame_snapshot(spec)?;
            if !self.reload.is_closed() || !self.focus.is_rendered(window) {
                return Ok(FrameStatus::Layout);
            }
        }
        let ready = if let Some(id) = spec.archive {
            self.archive_frame_ready(spec, id, window, cx)?
        } else if let Some(image) = &spec.open_image {
            self.image_frame_ready(spec, image, window, cx)?
        } else if let Some(right) = spec.file_layout() {
            self.split_frame_ready(spec, right, window, cx)?
        } else if let Some(tab) = spec.tab_layout() {
            self.new_tab_frame_ready(spec, tab, window, cx)?
        } else if spec.bots {
            self.bots_frame_ready(spec, window, cx)? && self.bot_draft_ready(draft, window, cx)?
        } else {
            match self.frame_content_ready(spec, draft, overlay, window, cx)? {
                FrameStatus::Ready => true,
                status => return Ok(status),
            }
        };
        let sidebar = spec.sidebar_drawer || self.panels.visible(Side::Sidebar, &self.state);
        if !ready {
            return Ok(FrameStatus::Layout);
        }
        if sidebar && self.update_fetch.is_some() {
            return Ok(FrameStatus::Loading);
        }
        if !self.frame_inspector_ready(spec, window, cx)? {
            return Ok(FrameStatus::Layout);
        }
        if spec.wants_overlay() {
            return self
                .overlay_content_ready(spec, window, cx)
                .map(FrameStatus::from_layout);
        }
        if !spec.sidebar_drawer {
            return Ok(FrameStatus::Ready);
        }
        ensure!(
            self.frame_unobscured(window, cx),
            "The sidebar drawer is blocked."
        );
        let was_visible = self.panels.visible(Side::Sidebar, &self.state);
        if !was_visible {
            self.panel_visibility(Side::Sidebar, true, window, cx);
        }
        ensure!(
            self.panels.drawer == Some(Side::Sidebar),
            "The sidebar drawer is not visible."
        );
        Ok(FrameStatus::from_layout(was_visible))
    }

    fn frame_unobscured(&self, window: &mut Window, cx: &mut App) -> bool {
        self.can_use_sidebar(cx) && !window.has_active_prompt() && !window.has_active_dialog(cx)
    }

    fn frame_content_ready(
        &mut self,
        spec: &Frame,
        draft: Option<&mut FrameDraft<'_>>,
        overlay: Option<&FrameOverlay>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<FrameStatus> {
        ensure!(self.offline.is_none(), "The worktree connection was lost.");
        if self.loading {
            return Ok(FrameStatus::Loading);
        }
        let target = match (spec.file, spec.tab) {
            (Some(id), _) if spec.preview || spec.wants_find() || spec.go_to_line => Some(
                file::text_file_destination(&self.nav, &self.machine.id, id)?,
            ),
            (Some(id), _) => Some(
                spec.registered_file
                    .select(&self.nav, &self.machine.id, id)?,
            ),
            (_, Some(id)) => Some(destination(&self.nav, &self.machine.id, id)?),
            _ => None,
        };
        if !self.visible {
            if target.is_none() {
                let routes = worktree_routes(&self.client, &self.machine)?;
                self.set_routes(routes, &[], window, cx);
                self.home
                    .update(cx, |home, cx| home.load_frame_models(spec, cx));
            }
            self.visible = true;
            self.state.sidebar = spec.sidebar;
            self.select_frame_destination(spec, target, window, cx);
            return Ok(FrameStatus::Layout);
        }
        if (spec.sidebar || spec.wants_overlay()) && self.sections.awaiting_order() {
            return Ok(FrameStatus::Loading);
        }
        let Some(target) = target else {
            ensure!(
                self.state.selected.is_none() && (self.selected_launch().is_none() || spec.opening),
                "New Chat is no longer selected."
            );
            return self
                .active_launcher()
                .update(cx, |home, cx| home.prepare_frame(spec, draft, window, cx));
        };
        ensure!(
            self.destination().as_ref() == Some(&target),
            "The selected tab changed during rendering."
        );
        if let Some(FrameOverlay::Find(find)) = overlay {
            return self
                .frame_find_ready(spec, find, &target, window, cx)
                .map(FrameStatus::from_layout);
        }
        if spec.file.is_some() {
            return self
                .frame_file_ready(&target, spec.preview, window, cx)
                .map(FrameStatus::from_layout);
        }
        match self.views.get(&target.pane) {
            Some(Content::Chat(id, view)) if spec.tab.is_some() => {
                let offset = spec.above_bottom;
                let verify = spec.info || spec.wants_overlay() || spec.tool_result.is_some();
                view.update(cx, |view, cx| {
                    if verify || draft.is_some() {
                        ensure!(
                            view.connection_id() == self.client.connection_id()
                                && Uuid::try_parse(view.session_id()).ok() == spec.tab,
                            "The requested local chat changed during rendering."
                        );
                    }
                    if spec.tool_result.is_some() {
                        ensure!(
                            spec.matches_worktree(&self.client)
                                && self.client.verified_server_id()
                                    == Some(self.machine.id.as_str())
                                && self.bots.is_none()
                                && self.archived_chat.is_none()
                                && view.session_id() == id.as_str()
                                && self.current().is_some_and(|pane| pane.id == target.pane
                                    && pane.session_id() == Some(id.as_str())),
                            "The selected worktree chat changed."
                        );
                    }
                    if let Some(draft) = draft
                        && !view.prepare_frame_draft(draft, window, cx)?
                    {
                        return Ok(false);
                    }
                    if let Some(result) = &spec.tool_result {
                        let item = spec.worked.context("Missing --worked for --tool-result.")?;
                        return view.prepare_tool_result_frame(item, result, offset, window, cx);
                    }
                    view.prepare_frame(spec.worked, spec.tools, offset, cx)
                })
                .map(FrameStatus::from_layout)
            }
            _ => anyhow::bail!("The selected tab is unavailable."),
        }
    }
}

fn worktree_pane(nav: &Navigation, id: Uuid) -> Result<&Pane> {
    one(nav
        .panes
        .iter()
        .filter(|pane| Uuid::try_parse(&pane.id).ok() == Some(id)))
    .context("Expected one matching worktree pane.")
}

fn active_workspace<'a>(nav: &'a Navigation, machine: &str, id: &str) -> Result<&'a Workspace> {
    let ws = ordinary_workspace(nav, machine, id)?;
    ensure!(!ws.is_archived, "Expected an active worktree workspace.");
    Ok(ws)
}

fn ordinary_workspace<'a>(nav: &'a Navigation, machine: &str, id: &str) -> Result<&'a Workspace> {
    let ws = one(nav
        .workspaces
        .iter()
        .filter(|w| w.id.eq_ignore_ascii_case(id)))
    .filter(|w| w.id == id)
    .context("Expected one matching workspace for the selected tab.")?;
    let project = one(nav
        .projects
        .iter()
        .filter(|p| p.id.eq_ignore_ascii_case(&ws.project_id)));
    ensure!(
        ws.server_id == machine && project.is_some_and(|p| p.id == ws.project_id && !p.is_bot),
        "Expected an ordinary workspace on the worktree machine."
    );
    Ok(ws)
}

fn worktree_chat(nav: &Navigation, id: Uuid) -> Result<&Session> {
    one(nav
        .sessions
        .iter()
        .filter(|s| Uuid::try_parse(&s.id).ok() == Some(id)))
    .context("Expected one matching worktree chat.")
}

fn destination(nav: &Navigation, machine: &str, id: Uuid) -> Result<Destination> {
    let session = worktree_chat(nav, id)?;
    ensure!(
        !session.is_archived && session.server_id.as_deref() == Some(machine),
        "The chat is archived or belongs to another machine."
    );
    let workspace_id = session
        .workspace_id
        .as_deref()
        .context("Missing workspace for the selected tab.")?;
    let workspace = active_workspace(nav, machine, workspace_id)?;
    ensure!(
        workspace.project_id == session.project_id,
        "The selected chat moved to another project."
    );
    let pane = one(nav.panes.iter().filter(|p| {
        p.workspace_id == workspace.id
            && p.session_id()
                .is_some_and(|v| v.eq_ignore_ascii_case(&session.id))
            && p.resource_server_id.as_deref().is_none_or(|v| v == machine)
    }))
    .context("The chat needs one open local tab.")?;
    ensure!(
        one(nav
            .panes
            .iter()
            .filter(|p| p.id.eq_ignore_ascii_case(&pane.id)))
        .is_some(),
        "Ambiguous tab identity."
    );
    Ok(Destination {
        workspace: workspace.id.clone(),
        pane: pane.id.clone(),
    })
}

fn one<T>(mut matches: impl Iterator<Item = T>) -> Option<T> {
    let first = matches.next()?;
    matches.next().is_none().then_some(first)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_the_unique_local_bot_home_can_be_rendered_as_a_conversation() {
        let mut nav = ordinary();
        let id = Uuid::nil().to_string();
        nav.workspaces[0].main_session_id = Some(id.clone());
        let active = |nav: &Navigation| super::conversation::verified_home(nav, "dev", &id).is_ok();
        assert!(!active(&nav));
        nav.projects[0].is_bot = true;
        assert!(active(&nav));
        assert!(super::destination(&nav, "dev", Uuid::nil()).is_err());
        nav.panes[0].resource_server_id = Some("peer".into());
        assert!(!active(&nav));
        nav.panes[0].resource_server_id = None;
        nav.sessions[0].is_archived = true;
        assert!(!active(&nav));
        nav.sessions[0].is_archived = false;
        nav.sessions.push(nav.sessions[0].clone());
        assert!(!active(&nav));
    }

    pub(super) fn ordinary() -> Navigation {
        serde_json::from_value(json!({
            "eventCursor": 1,
            "checkouts": [],
            "projects": [{"id":"p","name":"Garden","locations":[]}],
            "workspaces": [{"id":"w","serverId":"dev","projectId":"p","name":"Notes",
                "handle":"garden","isArchived":false,"createdAt":"1"}],
            "sessions":[{"id":Uuid::nil(),"serverId":"dev","workspaceId":"w","projectId":"p",
                "title":"Title","harnessId":"test","createdAt":"1"}],
            "panes":[{"id":"page","workspaceId":"w","providerId":"codevisor","paneType":"chat",
                "title":"Tab","resourceKind":"session","resourceId":Uuid::nil(),"revision":1,"createdAt":"1"}]
        })).unwrap()
    }

    #[test]
    fn selection_follows_the_open_tab_without_using_the_primary_chat() {
        let mut nav = ordinary();
        nav.workspaces[0].main_session_id = Some(Uuid::from_u128(1).to_string());
        assert_eq!(destination(&nav, "dev", Uuid::nil()).unwrap().pane, "page");
        assert!(destination(&nav, "dev", Uuid::from_u128(1)).is_err());
        nav.panes.clear();
        assert!(destination(&nav, "dev", Uuid::nil()).is_err());
    }

    #[test]
    fn selection_rejects_foreign_archived_or_duplicate_identifiers() {
        let mut nav = ordinary();
        let check = |nav: &Navigation| assert!(destination(nav, "dev", Uuid::nil()).is_err());
        assert!(destination(&nav, "other", Uuid::nil()).is_err());
        nav.panes[0].resource_server_id = Some("peer".into());
        check(&nav);
        nav.panes[0].resource_server_id = None;
        nav.workspaces[0].is_archived = true;
        check(&nav);
        nav.workspaces[0].is_archived = false;
        nav.workspaces[0].server_id = "peer".into();
        check(&nav);
        nav.workspaces[0].server_id = "dev".into();
        let mut duplicate = nav.workspaces[0].clone();
        duplicate.id = "W".into();
        nav.workspaces.push(duplicate);
        check(&nav);
        nav.workspaces.pop();
        let mut duplicate = nav.projects[0].clone();
        duplicate.id = "P".into();
        nav.projects.push(duplicate);
        check(&nav);
        nav.projects.pop();
        nav.projects[0].is_bot = true;
        check(&nav);
        nav.projects[0].is_bot = false;
        nav.sessions.push(nav.sessions[0].clone());
        check(&nav);
        nav.sessions.pop();
        nav.panes.push(nav.panes[0].clone());
        check(&nav);
    }

    #[cfg(unix)]
    #[test]
    fn local_file_frames_require_a_unique_live_checkout_and_reject_redirects() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap().join("project");
        std::fs::create_dir(&root).unwrap();
        let path = root.join("note.md");
        std::fs::write(&path, "# Hello").unwrap();
        let mut nav = ordinary();
        nav.checkouts.push(
            serde_json::from_value(json!({
                "id":"local","serverId":"dev","projectId":"p","path": root
            }))
            .unwrap(),
        );
        let pane = &mut nav.panes[0];
        pane.pane_type = "file".into();
        pane.resource_kind = Some("file".into());
        pane.resource_id = Some(path.display().to_string());
        pane.checkout_id = Some("local".into());
        pane.id = Uuid::nil().to_string();
        let read = |nav: &Navigation| file_destination(nav, "dev", Uuid::nil());
        assert_eq!(read(&nav).unwrap().workspace, "w");
        assert!(destination(&nav, "dev", Uuid::nil()).is_err());
        let mut project = nav.checkouts[0].clone();
        project.id = "other".into();
        project.path = root.with_extension("other").display().to_string();
        nav.checkouts.push(project);
        nav.panes[0].checkout_id = Some("other".into());
        assert!(read(&nav).is_err());
        nav.workspaces[0].main_session_id = Some(nav.sessions[0].id.clone());
        nav.sessions[0].checkout_id = Some("local".into());
        nav.sessions[0].cwd = Some(root.display().to_string());
        assert!(read(&nav).is_ok());
        nav.sessions.push(nav.sessions[0].clone());
        assert!(read(&nav).is_err());
        nav.sessions.pop();
        nav.sessions[0].cwd = None;
        assert!(read(&nav).is_err());
        nav.panes[0].checkout_id = Some("local".into());
        nav.checkouts.push(nav.checkouts[0].clone());
        assert!(read(&nav).is_err());
        nav.checkouts.pop();
        nav.checkouts[0].retired_at = Some("1".into());
        assert!(read(&nav).is_err());
        nav.checkouts[0].retired_at = None;
        nav.panes[0].resource_server_id = Some("other".into());
        assert!(read(&nav).is_err());
        nav.panes[0].resource_server_id = None;
        let outside = root.with_extension("md");
        std::fs::hard_link(&path, &outside).unwrap();
        assert!(read(&nav).is_err());
        std::fs::remove_file(&outside).unwrap();
        std::fs::rename(&path, &outside).unwrap();
        std::os::unix::fs::symlink(&outside, &path).unwrap();
        assert!(read(&nav).is_err());
        nav.panes[0].resource_id = Some(outside.display().to_string());
        assert!(read(&nav).is_err());
    }
}
