use super::{Desk, panes::Content, workspace::Tab};
use desktop_inspector::{Inspector, InspectorEvent};
use gpui::{Context, Entity, Window, prelude::*};
pub(super) struct Details {
    workspace: String,
    session: Option<String>,
    cwd: String,
    pub view: Entity<Inspector>,
}
impl Desk {
    pub(super) fn update_inspector(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        let Some(ws) = self
            .workspace()
            .filter(|ws| !ws.is_archived && self.state.inspector)
        else {
            self.inspector = None;
            return;
        };
        let workspace = ws.id.clone();
        let session = self
            .current()
            .and_then(|p| p.session_id())
            .map(str::to_owned)
            .or_else(|| ws.main_session_id.clone());
        let cwd = self
            .nav
            .directory(ws, self.current())
            .unwrap_or_default()
            .to_owned();
        let active = self
            .current()
            .filter(|p| p.provider_id == "codevisor" && p.pane_type == "file")
            .and_then(|p| p.resource_id.clone());
        if let Some(i) = self
            .inspector
            .as_ref()
            .filter(|i| i.workspace == workspace && i.session == session && i.cwd == cwd)
        {
            i.view.update(cx, |v, cx| v.set_active_file(active, cx));
            return;
        }
        let view = cx.new(|cx| {
            Inspector::new(
                self.client.clone(),
                workspace.clone(),
                session.clone(),
                cwd.clone(),
                w,
                cx,
            )
        });
        view.update(cx, |v, cx| v.set_active_file(active, cx));
        cx.subscribe_in(&view, w, |this, _, e, w, cx| this.inspect_event(e, w, cx))
            .detach();
        self.inspector = Some(Details {
            workspace,
            session,
            cwd,
            view,
        });
    }
    pub(super) fn inspect_event(
        &mut self,
        event: &InspectorEvent,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        match event {
            InspectorEvent::OpenFile(path) => self.open_file(path.clone(), false, w, cx),
            InspectorEvent::OpenDiff(path) => self.open_file(path.clone(), true, w, cx),
            InspectorEvent::OpenUrl(url) => self.create(Tab::browser(Some(url)), None, w, cx),
            InspectorEvent::OpenSession(id) => self.pick_session(id, w, cx),
            InspectorEvent::Insert(text) => {
                if self.current().is_none_or(|p| p.pane_type != "chat")
                    && let Some(id) = self.workspace().and_then(|ws| ws.main_session_id.clone())
                {
                    self.pick_session(&id, w, cx);
                }
                match self.current().and_then(|p| self.views.get(&p.id)) {
                    Some(Content::Chat(_, v)) => {
                        v.update(cx, |v, cx| v.insert(text.clone(), w, cx))
                    }
                    Some(Content::New(v)) => v.update(cx, |v, cx| v.insert(text.clone(), w, cx)),
                    _ => self.home.update(cx, |v, cx| v.insert(text.clone(), w, cx)),
                }
            }
        }
    }
}
