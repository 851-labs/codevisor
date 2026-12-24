use super::{Desk, Inspector, InspectorEvent, InspectorTab};
use crate::desk::{Content, documents::PreviewTarget};
use desktop_core::ConnectionId;
use desktop_inspector::{FilePane, FileRoute};
use gpui::{App, Context, WeakEntity, Window};

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct FileSource {
    pub(in crate::desk) connection: ConnectionId,
    pub(in crate::desk) root: String,
    checkout: Option<String>,
    agent: Option<String>,
}

impl FileSource {
    pub(in crate::desk) fn document(connection: ConnectionId, root: String) -> Self {
        Self {
            connection,
            root,
            checkout: None,
            agent: None,
        }
    }

    pub(in crate::desk) fn available(&self, desk: &Desk, cx: &App) -> bool {
        if self.agent.is_some() {
            desk.agent_files(cx).as_ref() == Some(self)
        } else {
            desk.preview_owner(self.connection, cx).is_some()
        }
    }

    fn preview(&self, route: &FileRoute) -> Option<PreviewTarget> {
        let (path, line, rendered) = match route {
            FileRoute::Preview(path) | FileRoute::Navigate(path) => (path, None, false),
            FileRoute::Reveal {
                path,
                line,
                rendered,
            } => (path, *line, *rendered),
            FileRoute::Renamed { .. } | FileRoute::Pin(_) => return None,
        };
        if path.trim().is_empty() {
            return None;
        }
        Some(PreviewTarget::Document {
            path: FilePane::resolve_path(&self.root, path),
            line,
            rendered,
        })
    }
}

impl Desk {
    pub(in crate::desk) fn agent_files(&self, cx: &App) -> Option<FileSource> {
        let pane = self.presented_agent()?;
        let connection = self
            .session_client(pane.resource_server_id.as_deref())?
            .connection_id();
        let owner = self.preview_owner(connection, cx)?;
        let session = pane.session_id()?;
        let directory = owner.nav.agent_checkout(&owner.machine.id, session)?;
        Some(FileSource {
            connection,
            root: directory.root.to_owned(),
            checkout: directory.id.map(str::to_owned),
            agent: Some(session.to_owned()),
        })
    }

    pub(super) fn inspector_files(&self, cx: &App) -> Option<FileSource> {
        if self.presented_agent().is_some() {
            return self.agent_files(cx);
        }
        self.file_checkout().map(|c| FileSource {
            connection: self.client.connection_id(),
            root: c.root,
            checkout: c.id,
            agent: None,
        })
    }

    pub(super) fn agent_file_handler(
        desk: WeakEntity<Self>,
        origin: WeakEntity<Inspector>,
    ) -> impl Fn(&FileRoute, &mut Window, &mut App) + use<> {
        move |route, window, cx| {
            let _ = desk.update(cx, |desk, cx| {
                let Some(view) = origin.upgrade() else { return };
                let Some(files) = desk.active_agent_files(cx) else {
                    return;
                };
                if desk
                    .inspector
                    .as_ref()
                    .is_some_and(|current| current.view == view)
                    && view.read(cx).tab() == InspectorTab::Files
                    && let Some(target) = files.preview(route)
                {
                    desk.preview_on(files, target, window, cx);
                }
            });
        }
    }

    fn active_agent_files(&self, cx: &App) -> Option<FileSource> {
        if !self.visible || self.modal_open() {
            return None;
        }
        let current = self.inspector.as_ref()?;
        let files = current.files.as_ref()?;
        (files.agent.is_some()
            && files.agent == current.session
            && current.connection == files.connection
            && files.available(self, cx))
        .then(|| files.clone())
    }

    pub(super) fn agent_file_event(
        &mut self,
        connection: ConnectionId,
        event: &InspectorEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(files) = self
            .active_agent_files(cx)
            .filter(|files| files.connection == connection)
        else {
            return;
        };
        match event {
            InspectorEvent::OpenFile(path) => {
                if let Some(target) = files.preview(&FileRoute::Preview(path.clone())) {
                    self.preview_on(files, target, window, cx);
                }
            }
            InspectorEvent::OpenDiff(path) if !path.trim().is_empty() => {
                let path = FilePane::resolve_path(&files.root, path);
                self.preview_on(files, PreviewTarget::Diff(path), window, cx);
            }
            InspectorEvent::Insert(text) => {
                if let Some(Content::Chat(id, chat)) =
                    self.current().and_then(|p| self.views.get(&p.id))
                    && files.agent.as_ref() == Some(id)
                    && chat.read(cx).connection_id() == connection
                {
                    chat.update(cx, |chat, cx| chat.insert(text.clone(), window, cx));
                }
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn connection() -> ConnectionId {
        desktop_core::Client::new("http://127.0.0.1:9102", None)
            .unwrap()
            .connection_id()
    }

    #[test]
    fn agent_previews_keep_the_checkout_and_its_navigation_target() {
        let files = FileSource::document(connection(), "/worktree".into());
        let route = FileRoute::Reveal {
            path: "docs/intro.md".into(),
            line: Some(13),
            rendered: true,
        };
        assert!(
            matches!(files.preview(&route), Some(PreviewTarget::Document {
            path, line: Some(13), rendered:true
        }) if path == "/worktree/docs/intro.md")
        );
        for route in [
            FileRoute::Preview("".into()),
            FileRoute::Pin("other.md".into()),
            FileRoute::Renamed {
                from: "previous".into(),
                to: "next".into(),
            },
        ] {
            assert!(files.preview(&route).is_none());
        }
    }

    #[test]
    fn shared_folder_names_do_not_transfer_an_agent_file_selection() {
        let files = FileSource {
            connection: connection(),
            root: "/checkout".into(),
            checkout: Some("branch".into()),
            agent: Some("remote".into()),
        };
        let mut next = files.clone();
        next.connection = connection();
        assert_ne!(files, next);
        let mut next = files.clone();
        next.checkout = Some("another".into());
        assert_ne!(files, next);
        next = files.clone();
        next.agent = Some("nested".into());
        assert_ne!(files, next);
        assert_ne!(
            files,
            FileSource::document(files.connection, files.root.clone())
        );
    }
}
