use super::{Desk, FilePane, FileRoute};
use crate::{desk::FileSource, overlay::Overlay};
use desktop_chat::{ChatPane, OpenDocument};
use desktop_core::{ConnectionId, navigation::Navigation};
use desktop_inspector::InspectorEvent;
use gpui::{App, AppContext, Context, Entity, EntityId, Window};

fn root<'a>(nav: &'a Navigation, machine: &str, session: &str) -> Option<&'a str> {
    let chat = nav.session(session).filter(|s| !s.is_archived)?;
    chat.cwd
        .as_deref()
        .filter(|path| !path.trim().is_empty())
        .or_else(|| {
            let project = nav.project(&chat.project_id)?;
            project
                .locations
                .iter()
                .find(|loc| loc.server_id == machine && !loc.folder_path.trim().is_empty())
                .map(|loc| loc.folder_path.as_str())
        })
}

pub(in crate::desk) enum PreviewTarget {
    Document {
        path: String,
        line: Option<u32>,
        rendered: bool,
    },
    Diff(String),
}

fn editor_root<'a>(nav: &'a Navigation, machine: &str, session: &str) -> Option<&'a str> {
    let chat = nav.session(session)?;
    if chat.is_archived
        || chat.server_id.as_deref().is_some_and(|id| id != machine)
        || chat
            .workspace_id
            .as_deref()
            .and_then(|id| nav.workspace(id))
            .is_some_and(|ws| ws.is_archived)
    {
        return None;
    }
    chat.cwd.as_deref().filter(|path| !path.trim().is_empty())
}

struct ChatOwner {
    pane: String,
    chat: EntityId,
    connection: ConnectionId,
    session: String,
}

impl ChatOwner {
    fn resolve<'a>(&self, desk: &'a Desk, cx: &'a App) -> Option<(&'a Desk, &'a str)> {
        if !desk.visible || desk.archived() || desk.modal_open() {
            return None;
        }
        let active = desk.layout()?.active()?;
        let pane = desk.displayed_pane(&self.pane)?;
        if !active.contains(&self.pane)
            || pane.workspace_id != desk.workspace()?.id
            || pane.session_id()? != self.session
            || desk
                .session_client(pane.resource_server_id.as_deref())?
                .connection_id()
                != self.connection
        {
            return None;
        }
        let super::Content::Chat(session, chat) = desk.views.get(&self.pane)? else {
            return None;
        };
        if chat.entity_id() != self.chat
            || chat.read(cx).connection_id() != self.connection
            || session != &self.session
            || !chat.read(cx).can_edit_workspace(cx)
        {
            return None;
        }
        let owner = desk.preview_owner(self.connection, cx)?;
        let root = editor_root(&owner.nav, &owner.machine.id, &self.session)?;
        Some((owner, root))
    }
}

impl Desk {
    pub(in crate::desk) fn connect_file_editor(
        chat: &Entity<ChatPane>,
        id: &str,
        cx: &mut Context<Self>,
    ) {
        let host = cx.weak_entity();
        let identity = std::rc::Rc::new(ChatOwner {
            pane: id.to_owned(),
            connection: chat.read(cx).connection_id(),
            session: chat.read(cx).session_id().to_owned(),
            chat: chat.entity_id(),
        });
        let open: Box<desktop_transcript::OpenWorkspacePage> =
            Box::new(move |path, line, window, cx| {
                let desk = host.upgrade()?;
                let (owner, directory) = identity.resolve(desk.read(cx), cx)?;
                let files = owner.files.clone()?;
                let client = owner.client.clone();
                let root = directory.to_owned();
                let expected = root.clone();
                let host = host.clone();
                let identity = identity.clone();
                let current = move |cx: &App| {
                    host.upgrade().is_some_and(|desk| {
                        identity
                            .resolve(desk.read(cx), cx)
                            .is_some_and(|(_, directory)| directory == expected)
                    })
                };
                files.open_lightbox(
                    &client,
                    desktop_inspector::WorkspaceFile {
                        root: &root,
                        path,
                        line,
                    },
                    current,
                    window,
                    cx,
                )
            });
        chat.update(cx, |chat, cx| chat.set_workspace_opener(open, cx));
    }

    pub(in crate::desk) fn preview_owned_document(
        &mut self,
        session: &str,
        target: &OpenDocument,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.preview_session_document(self.client.connection_id(), session, target, window, cx);
    }

    pub(in crate::desk) fn preview_session_document(
        &mut self,
        connection: ConnectionId,
        session: &str,
        target: &OpenDocument,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(owner) = self.preview_owner(connection, cx) else {
            return;
        };
        let source = if self
            .presented_agent()
            .is_some_and(|pane| pane.session_id() == Some(session))
        {
            self.agent_files(cx)
                .filter(|files| files.connection == connection)
        } else {
            root(&owner.nav, &owner.machine.id, session)
                .map(|root| FileSource::document(connection, root.into()))
        };
        let Some(source) = source else {
            self.notice =
                Some("The chat’s working directory is unavailable on this machine.".into());
            cx.notify();
            return;
        };
        let Some(FileRoute::Reveal {
            path,
            line,
            rendered,
        }) = FileRoute::from_document(&source.root, &target.path, target.line)
        else {
            self.notice = Some("This file link is unavailable.".into());
            cx.notify();
            return;
        };
        self.preview_on(
            source,
            PreviewTarget::Document {
                path,
                line,
                rendered,
            },
            window,
            cx,
        );
    }

    pub(in crate::desk) fn preview_document(
        &mut self,
        root: String,
        target: PreviewTarget,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.preview_on(
            FileSource::document(self.client.connection_id(), root),
            target,
            window,
            cx,
        );
    }

    pub(in crate::desk) fn preview_owner<'a>(
        &'a self,
        connection: ConnectionId,
        cx: &'a gpui::App,
    ) -> Option<&'a Desk> {
        let owner = if connection == self.client.connection_id() {
            self
        } else {
            self.peer(connection)?.read(cx)
        };
        (self.offline.is_none()
            && owner.offline.is_none()
            && owner.client.connection_id() == connection)
            .then_some(owner)
    }

    pub(in crate::desk) fn close_unavailable_preview(
        &mut self,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if let Some(source) = self.overlay.as_ref().and_then(Overlay::files)
            && !source.available(self, cx)
        {
            self.overlay = None;
            if self.visible {
                self.focus_current(w, cx);
            }
            cx.notify();
        }
    }

    pub(in crate::desk) fn preview_on(
        &mut self,
        source: FileSource,
        target: PreviewTarget,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(owner) = self
            .preview_owner(source.connection, cx)
            .filter(|_| source.available(self, cx))
        else {
            return;
        };
        let (client, files) = (owner.client.clone(), owner.files.clone());
        let (path, line, rendered, diff) = match target {
            PreviewTarget::Document {
                path,
                line,
                rendered,
            } => (path, line, rendered, false),
            PreviewTarget::Diff(path) => (path, None, false, true),
        };
        let host = cx.weak_entity();
        let file = cx.new(|cx| {
            let origin = cx.weak_entity();
            let directory = source.clone();
            FilePane::new_with_profile(
                client,
                source.root.clone(),
                path,
                diff,
                files.as_ref(),
                window,
                cx,
            )
            .on_file_route(move |route, w, cx| {
                let Some(view) = origin.upgrade() else { return };
                let _ = host.update(cx, |desk, cx| {
                    if !desk.visible
                        || !directory.available(desk, cx)
                        || !desk
                            .overlay
                            .as_ref()
                            .is_some_and(|overlay| overlay.contains(&view))
                    {
                        return;
                    }
                    let (path, line, rendered) = match route {
                        FileRoute::Preview(path) | FileRoute::Navigate(path) => {
                            (path.clone(), None, false)
                        }
                        FileRoute::Reveal {
                            path,
                            line,
                            rendered,
                        } => (path.clone(), *line, *rendered),
                        FileRoute::Renamed { .. } | FileRoute::Pin(_) => return,
                    };
                    if view.update(cx, |file, cx| file.navigate(&path, w, cx)) {
                        view.update(cx, |file, cx| file.reveal(line, rendered, w, cx));
                    } else {
                        desk.preview_on(
                            directory.clone(),
                            PreviewTarget::Document {
                                path,
                                line,
                                rendered,
                            },
                            w,
                            cx,
                        );
                    }
                });
            })
        });
        if diff {
            file.update(cx, |view, cx| view.set_uncommitted(cx));
        }
        cx.subscribe_in(
            &file,
            window,
            |desk, file, event: &desktop_inspector::FileDeleted, w, cx| {
                if desk
                    .overlay
                    .as_ref()
                    .is_some_and(|overlay| overlay.contains(file))
                    && file.read(cx).deleted(&event.path, cx)
                {
                    desk.dismiss(w, cx);
                }
            },
        )
        .detach();
        let origin = source.clone();
        cx.subscribe_in(
            &file,
            window,
            move |desk, file, event: &InspectorEvent, w, cx| {
                if !desk.visible
                    || !origin.available(desk, cx)
                    || !desk
                        .overlay
                        .as_ref()
                        .is_some_and(|overlay| overlay.contains(file))
                {
                    return;
                }
                match event {
                    InspectorEvent::OpenFile(path) => desk.preview_on(
                        origin.clone(),
                        PreviewTarget::Document {
                            path: path.clone(),
                            line: None,
                            rendered: false,
                        },
                        w,
                        cx,
                    ),
                    InspectorEvent::OpenDiff(path) => {
                        desk.preview_on(origin.clone(), PreviewTarget::Diff(path.clone()), w, cx)
                    }
                    InspectorEvent::OpenUrl(url) => {
                        if let Some(link) = desktop_browser::BrowserLink::parse(url) {
                            cx.open_url(&link.into_address());
                        }
                    }
                    _ => {}
                }
            },
        )
        .detach();
        file.update(cx, |view, cx| {
            view.reveal(line, rendered, window, cx);
            view.focus(window, cx);
        });
        self.overlay = Some(Overlay::new(file, 920., 680.).with_files(source));
        cx.notify();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn editable_links_require_the_original_session_worktree_even_when_a_project_clone_exists() {
        let mut nav = Navigation::default();
        nav.sessions.push(
            serde_json::from_value(json!({
                "id":"s","title":"Chat","projectId":"p","harnessId":"h","createdAt":"",
                "serverId":"peer","cwd":"/worktree"
            }))
            .unwrap(),
        );
        nav.projects.push(
            serde_json::from_value(json!({
                "id":"p","name":"Project","locations":[{"serverId":"peer","folderPath":"/main"}]
            }))
            .unwrap(),
        );
        assert_eq!(editor_root(&nav, "peer", "s"), Some("/worktree"));
        assert_eq!(editor_root(&nav, "another", "s"), None);
        nav.sessions[0].is_archived = true;
        assert_eq!(editor_root(&nav, "peer", "s"), None);
        nav.sessions[0].is_archived = false;
        nav.sessions[0].cwd = None;
        assert_eq!(root(&nav, "peer", "s"), Some("/main"));
        assert_eq!(editor_root(&nav, "peer", "s"), None);
    }

    #[test]
    fn peer_links_only_use_the_chat_directory_or_its_own_machines_checkout() {
        let mut nav = Navigation::default();
        nav.sessions.push(
            serde_json::from_value(json!({
                "id":"s","title":"Chat","projectId":"p","harnessId":"h","createdAt":"",
                "cwd":"/worktree"
            }))
            .unwrap(),
        );
        nav.projects.push(
            serde_json::from_value(json!({
                "id":"p","name":"Test","locations":[
                    {"serverId":"host","folderPath":"/host"},
                    {"serverId":"peer","folderPath":"/owner"}
                ]
            }))
            .unwrap(),
        );
        assert_eq!(root(&nav, "peer", "s"), Some("/worktree"));
        nav.sessions[0].cwd = None;
        assert_eq!(root(&nav, "peer", "s"), Some("/owner"));
        assert_eq!(root(&nav, "missing", "s"), None);
        nav.sessions[0].is_archived = true;
        assert_eq!(root(&nav, "peer", "s"), None);
    }
}
