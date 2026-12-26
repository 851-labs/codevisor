use super::{Checkout, Desk, Inspector, InspectorEvent, InspectorTab, inspected_chat};
use crate::desk::{Content, documents::PreviewTarget};
use desktop_core::{
    ConnectionId,
    navigation::{Navigation, Pane, Workspace},
};
use desktop_inspector::{FilePane, FileRoute, InspectorFiles};
use gpui::{App, Context, WeakEntity, Window};

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct FileSource {
    pub(in crate::desk) connection: ConnectionId,
    pub(in crate::desk) root: String,
    checkout: Option<String>,
    agent: Option<String>,
}

struct FilesScope {
    workspace: String,
    source: FileSource,
}

#[derive(Clone, Copy, Debug)]
pub(in crate::desk) enum FileContext {
    Document,
    Inspector,
}

impl FileContext {
    pub(super) fn checkout(
        self,
        nav: &Navigation,
        ws: &Workspace,
        current: Option<&Pane>,
    ) -> Option<Checkout> {
        if matches!(self, Self::Document)
            && let Some(pane) = current
                .filter(|pane| matches!(pane.pane_type.as_str(), "file" | "markdown" | "review"))
        {
            return Checkout::at(nav, ws, Some(pane));
        }
        let local = inspected_chat(nav, ws, current).filter(|pane| {
            pane.resource_server_id
                .as_ref()
                .is_none_or(|id| *id == ws.server_id)
        });
        Checkout::at(nav, ws, local)
    }

    pub(super) fn resolve(self, desk: &Desk) -> Option<Checkout> {
        let ws = desk
            .workspace()
            .filter(|ws| ws.server_id == desk.machine.id)?;
        self.checkout(&desk.nav, ws, desk.current())
    }

    pub(in crate::desk) fn active(self, desk: &Desk) -> Option<Checkout> {
        let checkout = self.resolve(desk)?;
        if matches!(self, Self::Inspector) {
            let details = desk.inspector.as_ref()?;
            let files = details.files.as_ref()?;
            if desk.state.selected.as_ref() != Some(&details.workspace)
                || !files.matches_checkout(desk.client.connection_id(), &checkout)
            {
                return None;
            }
        }
        Some(checkout)
    }
}

impl FilesScope {
    fn new(workspace: &str, source: FileSource) -> Option<Self> {
        (!workspace.is_empty() && !source.root.is_empty()).then(|| Self {
            workspace: workspace.to_owned(),
            source,
        })
    }

    fn matches(&self, workspace: &str, source: Option<&FileSource>) -> bool {
        self.workspace == workspace && source == Some(&self.source)
    }
}

pub(in crate::desk) struct HiddenFiles {
    scope: FilesScope,
    files: InspectorFiles,
}

impl HiddenFiles {
    pub(super) fn restore(
        self,
        workspace: &str,
        source: Option<&FileSource>,
    ) -> Option<InspectorFiles> {
        self.scope.matches(workspace, source).then_some(self.files)
    }
}

impl FileSource {
    fn matches_checkout(&self, connection: ConnectionId, checkout: &Checkout) -> bool {
        self.agent.is_none()
            && self.connection == connection
            && self.root == checkout.root
            && self.checkout == checkout.id
    }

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
    pub(super) fn hide_inspector(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(details) = &self.inspector {
            self.hidden_files = details.files.clone().and_then(|source| {
                let scope = FilesScope::new(&details.workspace, source)?;
                let files = details.view.update(cx, Inspector::hide_files)?;
                Some(HiddenFiles { scope, files })
            });
            self.release_inspector(window, cx);
        }
        if let Some(hidden) = &self.hidden_files
            && self.workspace().is_none_or(|ws| {
                ws.is_archived
                    || !hidden
                        .scope
                        .matches(&ws.id, self.inspector_files(cx).as_ref())
            })
        {
            self.hidden_files = None;
        }
    }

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
        FileContext::Inspector.resolve(self).map(|c| FileSource {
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
    fn file_actions_only_use_the_tree_that_displayed_the_path() {
        let (nav, ws) = super::super::tests::checkout_fixture();
        let checkout = FileContext::Inspector
            .checkout(&nav, &ws, nav.pane("doc"))
            .unwrap();
        let local = connection();
        let mut files = FileSource {
            connection: local,
            root: checkout.root.clone(),
            checkout: checkout.id.clone(),
            agent: None,
        };
        assert!(files.matches_checkout(local, &checkout));
        assert!(!files.matches_checkout(connection(), &checkout));
        files.checkout = Some("reassigned".into());
        assert!(!files.matches_checkout(local, &checkout));
        files.checkout = checkout.id.clone();
        files.root = "/moved".into();
        assert!(!files.matches_checkout(local, &checkout));
        files.root = checkout.root.clone();
        files.agent = Some("helper".into());
        assert!(!files.matches_checkout(local, &checkout));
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

#[cfg(test)]
mod retained {
    use super::{FileSource, FilesScope};

    fn root() -> FileSource {
        FileSource {
            connection: desktop_core::Client::new("http://127.0.0.1:9102", None)
                .unwrap()
                .connection_id(),
            root: "/checkout".into(),
            checkout: Some("branch".into()),
            agent: Some("helper".into()),
        }
    }

    #[test]
    fn hidden_files_stay_with_the_current_workspace_and_verified_source() {
        let source = root();
        let scope = FilesScope::new("workspace", source.clone()).unwrap();
        assert!(scope.matches("workspace", Some(&source)));
        assert!(!scope.matches("another", Some(&source)));
        assert!(!scope.matches("workspace", None));
        assert!(!scope.matches("workspace", Some(&root())));
        for mismatch in [
            FileSource {
                checkout: Some("new-checkout".into()),
                ..source.clone()
            },
            FileSource {
                agent: None,
                ..source.clone()
            },
            FileSource {
                root: "/new".into(),
                ..source.clone()
            },
        ] {
            assert!(!scope.matches("workspace", Some(&mismatch)));
        }
    }

    #[test]
    fn missing_workspace_or_folder_never_preserves_a_hidden_tree() {
        assert!(FilesScope::new("", root()).is_none());
        assert!(
            FilesScope::new(
                "w",
                FileSource {
                    root: String::new(),
                    ..root()
                }
            )
            .is_none()
        );
    }
}
