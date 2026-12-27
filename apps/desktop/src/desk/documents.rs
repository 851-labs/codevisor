mod model;
mod peer;
pub(super) use peer::PreviewTarget;
mod rename;

use super::{
    Desk,
    inspect::FileContext,
    panes::Content,
    workspace::{Checkout, FocusRequest, Tab},
};
use crate::profile::Preview;
use desktop_core::{navigation::Pane, segment};
use desktop_inspector::{FilePane, FileRoute};
use desktop_ui::run_in;
use gpui::{App, Context, EntityId, WeakEntity, Window};
pub(super) use model::Queue;
use model::{Mode, Plan, Request, document};
use uuid::Uuid;

pub(super) fn retarget<'a>(previous: &Pane, current: &'a Pane) -> Option<&'a str> {
    let path = document(current)?;
    (current.id == previous.id
        && current.workspace_id == previous.workspace_id
        && current.resource_server_id == previous.resource_server_id
        && current.checkout_id == previous.checkout_id
        && current.revision >= previous.revision
        && document(previous)? != path)
        .then_some(path)
}

pub(super) enum FileOrigin {
    Pane(String),
    Inspector(EntityId),
}

impl FileOrigin {
    fn opening<'a>(&self, route: &'a FileRoute) -> Option<(&'a str, Mode)> {
        match route {
            FileRoute::Preview(path) => Some((path, Mode::Preview)),
            FileRoute::Navigate(path) => match self {
                Self::Pane(id) => Some((path, Mode::Navigate(id.clone()))),
                Self::Inspector(_) => None,
            },
            FileRoute::Reveal {
                path,
                line,
                rendered,
            } => Some((
                path,
                Mode::Reveal {
                    line: *line,
                    rendered: *rendered,
                },
            )),
            FileRoute::Pin(_) | FileRoute::Renamed { .. } => None,
        }
    }

    fn context(&self, desk: &Desk) -> Option<FileContext> {
        match self {
            Self::Pane(id) if desk.current()?.id == *id => Some(FileContext::Document),
            Self::Inspector(id) if desk.inspector.as_ref()?.view.entity_id() == *id => {
                Some(FileContext::Inspector)
            }
            _ => None,
        }
    }
}

impl Desk {
    pub(super) fn document_handler(
        workspace: &str,
        origin: FileOrigin,
        owner: WeakEntity<Self>,
    ) -> impl Fn(&FileRoute, &mut Window, &mut App) + use<> {
        let ws = workspace.to_owned();
        move |route, window, cx| {
            let _ = owner.update(cx, |desk, cx| match route {
                FileRoute::Pin(path) => {
                    if let FileOrigin::Pane(id) = &origin
                        && desk
                            .state
                            .previews
                            .get(&ws)
                            .is_some_and(|p| FilePane::same_path(&p.path, path))
                    {
                        desk.keep_document(&ws, id, cx);
                    }
                }
                FileRoute::Renamed { from, to } => {
                    desk.request_file(
                        &ws,
                        Request::Rename {
                            from: from.clone(),
                            to: to.clone(),
                        },
                        window,
                        cx,
                    );
                }
                _ if desk.state.selected.as_ref() != Some(&ws) => {}
                route => {
                    let Some(checkout) =
                        origin.context(desk).and_then(|source| source.active(desk))
                    else {
                        return;
                    };
                    let Some((path, mode)) = origin.opening(route) else {
                        return;
                    };
                    desk.open_in_checkout(checkout, path, mode, window, cx);
                }
            });
        }
    }

    pub(super) fn sync_file_recents(&mut self, cx: &mut Context<Self>) {
        let Some(Content::File(_, view)) = self.current().and_then(|p| self.views.get(&p.id))
        else {
            return;
        };
        let view = view.clone();
        let Some(Checkout { root, .. }) = self.file_checkout() else {
            return;
        };
        if view.update(cx, |file, cx| {
            file.sync_recents(&mut self.state.recent_files, &root, cx)
        }) {
            self.save(cx);
        }
    }

    pub(super) fn prune_previews(&mut self) {
        let layouts = &self.state.layouts;
        self.state.previews.retain(|ws, preview| {
            layouts
                .get(ws)
                .is_some_and(|layout| preview.standalone(layout))
        });
    }

    pub(super) fn keep_document(&mut self, ws: &str, pane: &str, cx: &mut Context<Self>) {
        if self.state.pin(ws, pane) {
            self.save(cx);
            cx.notify();
        }
    }

    pub(super) fn open_chat_document(
        &mut self,
        session: &str,
        target: &desktop_chat::OpenDocument,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(ws) = self.workspace() else { return };
        let Some(chat) = self.nav.panes_for(&ws.id).find(|p| {
            p.session_id() == Some(session)
                && p.resource_server_id
                    .as_ref()
                    .is_none_or(|id| *id == self.machine.id)
        }) else {
            return;
        };
        let Some(checkout) = Checkout::at(&self.nav, ws, Some(chat)) else {
            return;
        };
        if let Some(FileRoute::Reveal {
            path,
            line,
            rendered,
        }) = FileRoute::from_document(&checkout.root, &target.path, target.line)
        {
            self.open_in_checkout(checkout, &path, Mode::Reveal { line, rendered }, window, cx);
        }
    }

    pub(super) fn open_document(
        &mut self,
        path: String,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if let Some(checkout) = self.file_checkout() {
            self.open_checkout_document(checkout, &path, window, cx);
        }
    }

    pub(super) fn open_checkout_document(
        &mut self,
        checkout: Checkout,
        path: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.open_in_checkout(checkout, path, Mode::Keep, window, cx);
    }

    fn open_in_checkout(
        &mut self,
        checkout: Checkout,
        path: &str,
        mode: Mode,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(ws) = self.workspace().filter(|ws| !ws.is_archived) else {
            return;
        };
        let path = FilePane::resolve_path(&checkout.root, path);
        if path.is_empty() {
            return;
        }
        if self.bots.is_some() {
            let (line, rendered) = match mode {
                Mode::Reveal { line, rendered } => (line, rendered),
                _ => (None, false),
            };
            self.preview_document(
                checkout.root,
                PreviewTarget::Document {
                    path,
                    line,
                    rendered,
                },
                window,
                cx,
            );
            return;
        }
        let ws = ws.id.clone();
        let focus = self.claim_open_focus();
        self.request_file(
            &ws,
            Request::Open {
                path,
                mode,
                checkout,
                focus,
            },
            window,
            cx,
        );
    }

    fn request_file(
        &mut self,
        ws: &str,
        request: Request,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.documents.enqueue(ws, request) {
            self.next_file(ws, window, cx);
        }
    }

    fn next_file(&mut self, ws: &str, window: &mut Window, cx: &mut Context<Self>) {
        while let Some(request) = self.documents.first(ws).cloned() {
            match request {
                Request::Rename { from, to } => {
                    if self.rename_documents(ws, &from, &to, window, cx) {
                        return;
                    }
                }
                Request::Open {
                    path,
                    mode,
                    checkout,
                    focus,
                } if self.state.selected.as_deref() == Some(ws)
                    && self
                        .nav
                        .workspace(ws)
                        .is_some_and(|workspace| checkout.current(&self.nav, workspace)) =>
                {
                    let plan = model::plan(
                        &self.nav,
                        &self.state,
                        ws,
                        &path,
                        &mode,
                        checkout.id.as_deref(),
                    );
                    let target = match plan {
                        Plan::Select(id) => {
                            let id = id.to_owned();
                            self.activate_document(ws, &id, mode.clone(), &focus, window, cx);
                            None
                        }
                        Plan::Ignore => None,
                        Plan::Retarget(pane) => Some((pane.id.clone(), Some(pane.clone()))),
                        Plan::Create(id) => Some((
                            id.filter(|_| self.retains_open_focus(&focus, window))
                                .map(str::to_owned)
                                .unwrap_or_else(|| Uuid::new_v4().to_string()),
                            None,
                        )),
                    };
                    if let Some((id, original)) = target {
                        let write = Write {
                            ws: ws.into(),
                            id,
                            original,
                            checkout,
                            path,
                            mode,
                            focus,
                        };
                        if self.client.is_runner() {
                            if let Some(pane) = self.write_runner_file(
                                &write.ws,
                                &write.id,
                                &write.path,
                                write.original.as_ref(),
                            ) {
                                self.accept_document(&write, pane, window, cx);
                            } else {
                                self.notice =
                                    Some("Could not open this file in the sandbox.".into());
                                cx.notify();
                            }
                        } else if self.write_document(write, window, cx) {
                            return;
                        }
                    }
                }
                _ => {}
            }
            self.documents.finish(ws);
        }
    }

    fn activate_document(
        &mut self,
        ws: &str,
        id: &str,
        mode: Mode,
        focus: &FocusRequest,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if mode != Mode::Preview {
            self.keep_document(ws, id, cx);
        }
        if self.state.selected.as_deref() != Some(ws) || !self.retains_open_focus(focus, window) {
            self.show(false, window, cx);
            return;
        }
        self.pending = None;
        self.pending_session = None;
        self.state
            .layouts
            .entry(ws.to_owned())
            .or_default()
            .select(id);
        self.sections.reveal.request();
        if mode != Mode::Preview {
            self.panels.drawer = None;
        }
        self.show(mode != Mode::Preview, window, cx);
        if let Mode::Reveal { line, rendered } = mode
            && let Some(Content::File(_, view)) = self.views.get(id)
        {
            view.update(cx, |file, cx| file.reveal(line, rendered, window, cx));
        }
        self.save(cx);
    }

    fn write_document(
        &mut self,
        write: Write,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        let owner = if write.original.is_none() {
            let Some(owner) = self.begin_tab_write(&write.ws, &write.id, cx) else {
                return false;
            };
            Some(owner)
        } else {
            None
        };
        let client = self.client.clone();
        let endpoint = pane_endpoint(&write.ws, &write.id);
        let replace = write.original.is_some();
        let mut tab = Tab::new("file", &FilePane::file_name(&write.path)).file(&write.path);
        if !replace {
            tab = tab.checkout(write.checkout.id.as_deref());
        }
        let body = tab.body();
        run_in(
            window,
            cx,
            async move {
                if replace {
                    client.patch::<Pane>(&endpoint, &body).await
                } else {
                    client.put::<Pane>(&endpoint, &body).await
                }
            },
            move |desk, result, w, cx| {
                if owner.as_ref().is_none_or(|owner| {
                    !desk.checking_tab_write(owner, &write.id, result.as_ref().ok(), cx)
                }) {
                    match result {
                        Ok(pane) => desk.accept_document(&write, pane, w, cx),
                        Err(e) => {
                            desk.notice = Some(format!("Could not open file. {e}"));
                            desk.refresh();
                        }
                    }
                }
                desk.documents.finish(&write.ws);
                desk.next_file(&write.ws, w, cx);
            },
        )
        .detach();
        true
    }

    fn accept_document(
        &mut self,
        write: &Write,
        pane: Pane,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if pane.id != write.id
            || pane.workspace_id != write.ws
            || document(&pane) != Some(write.path.as_str())
            || pane.checkout_id != write.checkout.id
            || self
                .nav
                .workspace(&write.ws)
                .is_none_or(|ws| !write.checkout.current(&self.nav, ws))
            || !model::apply_write(&mut self.nav, write.original.as_ref(), pane)
        {
            self.refresh();
            return;
        }
        self.reconcile(w, cx);
        if write.mode == Mode::Preview {
            self.state.previews.insert(
                write.ws.clone(),
                Preview {
                    pane: write.id.clone(),
                    path: write.path.clone(),
                },
            );
            self.prune_previews();
        }
        self.activate_document(
            &write.ws,
            &write.id,
            write.mode.clone(),
            &write.focus,
            w,
            cx,
        );
        self.save(cx);
    }
}

pub(super) fn pane_endpoint(ws: &str, id: &str) -> String {
    format!("/v1/workspaces/{}/panes/{}", segment(ws), segment(id))
}

struct Write {
    ws: String,
    id: String,
    original: Option<Pane>,
    checkout: Checkout,
    focus: FocusRequest,
    path: String,
    mode: Mode,
}
