mod reopen;
mod selection;
mod terminal;
use super::{Desk, Direction, browser::Opening, panes::Content};
use crate::{
    overlay::Overlay,
    picker::{Item, Pick, Picker},
};
use desktop_browser::BrowserLink;
use desktop_core::{navigation::Pane, segment};
use desktop_ui::run_in;
use gpui::{Context, Window, prelude::*};
use gpui_kit_assets::IconName;
pub(super) use reopen::ClosedPane;
use serde_json::{Value, json};
pub(super) use terminal::terminal_key;
use uuid::Uuid;

#[derive(Clone)]
pub(super) struct Tab {
    kind: String,
    title: String,
    resource: Option<String>,
    metadata: Option<String>,
    provider: String,
    resource_kind: Option<String>,
    resource_server_id: Option<String>,
    checkout_id: Option<String>,
    link: Option<BrowserLink>,
}

pub(super) enum Placement {
    Focus(Option<(String, Direction)>),
    Reopen(Box<ClosedPane>),
    Background,
    Window,
    #[cfg(feature = "screen")]
    Setup {
        key: String,
        command: String,
    },
}

impl Tab {
    pub(super) fn file_picker(root: &str) -> Self {
        let mut path = root.to_owned();
        if !path.ends_with(['/', '\\']) {
            path.push(
                if root.starts_with(r"\\") || root.as_bytes().get(1..3) == Some(b":\\") {
                    '\\'
                } else {
                    '/'
                },
            );
        }
        Self::new("file", "Open File").file(&path)
    }

    pub(super) fn file(mut self, path: &str) -> Self {
        self.resource_kind = Some("file".into());
        self.resource = Some(path.into());
        self
    }
    pub(super) fn new(kind: &str, title: &str) -> Self {
        Self {
            kind: kind.into(),
            title: title.into(),
            provider: "codevisor".into(),
            resource: None,
            metadata: None,
            resource_kind: None,
            resource_server_id: None,
            checkout_id: None,
            link: None,
        }
    }

    pub(super) fn chat(chat: &desktop_core::navigation::Session, server: Option<&str>) -> Self {
        let mut tab = Self::new(
            "chat",
            if chat.title.trim().is_empty() {
                "Chat"
            } else {
                &chat.title
            },
        );
        tab.resource_kind = Some("session".into());
        tab.resource = Some(chat.id.clone());
        tab.resource_server_id = server.map(str::to_owned);
        tab
    }

    pub(super) fn terminal() -> Self {
        let mut tab = Self::new("terminal", "Terminal");
        tab.resource_kind = Some("terminal".into());
        tab.resource = Some(Uuid::new_v4().to_string());
        tab
    }

    #[cfg(feature = "screen")]
    pub(super) fn desktop_setup(command: String) -> (Self, Placement) {
        let mut tab = Self::new("terminal", "Desktop setup");
        let key = Uuid::new_v4().to_string();
        tab.resource_kind = Some("terminal".into());
        tab.resource = Some(key.clone());
        (tab, Placement::Setup { key, command })
    }

    pub(super) fn browser(link: Option<BrowserLink>) -> Self {
        let mut tab = Self::new("browser", "Browser");
        tab.metadata = link.as_ref().and_then(|link| link.metadata(None));
        tab.link = link;
        tab
    }

    #[cfg(feature = "screen")]
    pub(super) fn display(simulator: bool) -> Self {
        let mut tab = if simulator {
            Self::new("simulator", "Simulator")
        } else {
            Self::new("screen-sharing", "Screen Sharing")
        };
        tab.metadata = Some(json!({"schemaVersion":1}).to_string());
        tab
    }
    pub(super) fn review_path(metadata: Option<&str>) -> Option<String> {
        let data: Value = serde_json::from_str(metadata?).ok()?;
        data.get("path")?.as_str().map(str::to_owned)
    }

    fn matches_file(&self, pane: &Pane) -> bool {
        if pane.pane_type != self.kind
            || pane.provider_id != self.provider
            || pane.resource_id != self.resource
        {
            return false;
        }
        if self.kind == "review" {
            return Self::review_path(pane.metadata.as_deref()).unwrap_or_default()
                == Self::review_path(self.metadata.as_deref()).unwrap_or_default();
        }
        pane.metadata == self.metadata
    }

    pub(super) fn app(resource: &desktop_browser::PluginAppResource) -> Self {
        let mut tab = Self::new("app", &resource.server_name);
        tab.provider = "plugin-app".into();
        tab.resource_kind = Some("app-view".into());
        tab.resource = Some(resource.view_id.clone());
        tab.metadata = serde_json::to_string(resource).ok();
        tab
    }

    pub(super) fn plugin(id: &str, kind: &str, title: &str) -> Self {
        let mut tab = Self::new(kind, title);
        tab.provider = format!("plugin:{id}");
        tab
    }

    pub(super) fn body(self) -> Value {
        let mut data = json!({"providerId":self.provider,"paneType":self.kind,"title":self.title});
        for (name, value) in [
            ("resourceKind", self.resource_kind),
            ("resourceId", self.resource),
            ("resourceServerId", self.resource_server_id),
            ("checkoutId", self.checkout_id),
            ("metadata", self.metadata),
        ] {
            if let Some(value) = value {
                data[name] = json!(value);
            }
        }
        data
    }
}

impl Desk {
    pub(super) fn open_file(
        &mut self,
        path: String,
        diff: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(workspace) = self.workspace().filter(|ws| !ws.is_archived) else {
            return;
        };
        if !diff {
            self.open_document(path, window, cx);
            return;
        }
        if self.bots.is_some() {
            let root = self.file_root().unwrap_or_default().to_owned();
            self.preview_document(
                root,
                super::documents::PreviewTarget::Diff(path),
                window,
                cx,
            );
            return;
        }
        let mut tab = Tab::new("review", "Changes");
        tab.metadata = Some(json!({"schemaVersion":1,"path":path}).to_string());
        let found = self
            .nav
            .panes_for(&workspace.id)
            .find(|p| tab.matches_file(p))
            .cloned();
        if let Some(pane) = found {
            self.reveal_pane(&pane, None, window, cx);
        } else {
            self.create(tab, None, window, cx);
        }
    }

    pub(super) fn create(
        &mut self,
        tab: Tab,
        split: Option<Direction>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(workspace) = self.workspace().filter(|ws| !ws.is_archived) else {
            return;
        };
        let target = workspace.id.clone();
        let split = split.and_then(|direction| self.current().map(|p| (p.id.clone(), direction)));
        let id = self
            .current()
            .filter(|p| split.is_none() && crate::layout::LocalTab::is_blank(p))
            .map(|p| p.id.clone())
            .unwrap_or_else(|| Uuid::new_v4().to_string());
        self.upsert(target, id, tab, Placement::Focus(split), window, cx);
    }

    pub(super) fn upsert(
        &mut self,
        workspace: String,
        id: String,
        mut tab: Tab,
        placement: Placement,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let link = tab.link.take();
        let body = tab.body();
        let client = self.client.clone();
        let path = format!(
            "/v1/workspaces/{}/panes/{}",
            segment(&workspace),
            segment(&id)
        );
        run_in(
            window,
            cx,
            async move { client.put::<Pane>(&path, &body).await },
            move |this, result, window, cx| {
                let popup = this.browser_tabs.take_popup(&id);
                this.finish_plugin_open(&id, result.as_ref().ok(), window, cx);
                match result {
                    Ok(pane) if pane.workspace_id == workspace && pane.id == id => {
                        if this
                            .nav
                            .pane(&id)
                            .is_some_and(|p| p.revision > pane.revision)
                        {
                            this.refresh();
                            return;
                        }
                        this.nav.panes.retain(|current| current.id != pane.id);
                        this.nav.panes.push(pane.clone());
                        this.nav.normalize();
                        this.reconcile(window, cx);
                        if let Some(opening) = popup
                            .map(Opening::Popup)
                            .or_else(|| link.map(Opening::Link))
                        {
                            if pane.pane_type != "browser" || pane.provider_id != "codevisor" {
                                this.refresh();
                                return;
                            }
                            if let Opening::Popup(child) = &opening {
                                if !this.accept_popup(&pane, child, cx) {
                                    if this
                                        .nav
                                        .workspace(&workspace)
                                        .is_some_and(|ws| can_close(ws, &pane, &pane))
                                    {
                                        this.close_server_pane(pane, false, None, window, cx);
                                    }
                                    return;
                                }
                                if let Some(layout) = this.state.layouts.get_mut(&workspace) {
                                    layout.place_child_after(child.opener_id(), &pane.id);
                                }
                            }
                            if let Some(view) =
                                this.attach_browser(&pane, Some(opening), window, cx)
                            {
                                this.views
                                    .insert(pane.id.clone(), Content::Browser(pane.clone(), view));
                            }
                        }
                        match placement {
                            Placement::Focus(split)
                                if this.state.selected.as_ref() == Some(&workspace) =>
                            {
                                this.reveal_pane(&pane, split, window, cx);
                            }
                            Placement::Reopen(closed) => {
                                closed.restore(this, &pane);
                                if this.state.selected.as_ref() == Some(&workspace) {
                                    this.reveal_pane(&pane, None, window, cx);
                                } else {
                                    this.save(cx);
                                }
                            }
                            Placement::Window => this.show_browser_window(&id, window, cx),
                            #[cfg(feature = "screen")]
                            Placement::Setup { key, command } => {
                                this.finish_setup_terminal(&pane, &key, command, window, cx)
                            }
                            _ => {
                                this.save(cx);
                                cx.notify();
                            }
                        }
                    }
                    Ok(_) => this.refresh(),
                    Err(error) => {
                        if let Placement::Reopen(closed) = placement {
                            this.remember_closed(*closed);
                        }
                        this.notice = Some(format!("{error:#}"));
                    }
                }
            },
        )
        .detach();
    }

    pub(super) fn close(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(pane) = self.current().cloned() else {
            return;
        };
        self.request_close(vec![pane], window, cx);
    }

    pub(super) fn close_tab(&mut self, pane: &str, window: &mut Window, cx: &mut Context<Self>) {
        let Some(ws) = self.nav.pane(pane).map(|p| p.workspace_id.clone()) else {
            return;
        };
        let Some(tree) = self
            .state
            .layouts
            .get(&ws)
            .and_then(|layout| layout.tabs.iter().find(|t| t.contains(pane)))
        else {
            return;
        };
        let mut leaves = Vec::new();
        tree.leaves(&mut leaves);
        let items = leaves
            .into_iter()
            .filter_map(|id| self.nav.pane(id).cloned())
            .collect();
        self.request_close(items, window, cx);
    }

    fn should_stop(&self, pane: &Pane, cx: &gpui::App) -> bool {
        self.chat_owner(pane, cx)
            .is_some_and(|(_, session)| working_chat(&session))
    }

    pub(super) fn request_close(
        &mut self,
        panes: Vec<Pane>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(ws) = panes
            .first()
            .and_then(|p| self.nav.workspace(&p.workspace_id))
            .filter(|ws| !ws.is_archived)
        else {
            return;
        };
        if panes.len() == self.nav.panes_for(&ws.id).count()
            && !panes.iter().all(crate::layout::LocalTab::matches)
        {
            crate::confirm::ask(
                crate::confirm::Question::CloseWindow,
                window,
                cx,
                |_, _, w, cx| {
                    if !crate::shell::tray::hide(w, cx) {
                        desktop_ui::close_window(w, cx);
                    }
                },
            );
            return;
        }
        if panes.iter().any(|pane| is_primary(ws, pane)) {
            self.notice = Some("The main chat stays open with its workspace.".into());
            cx.notify();
            return;
        }
        if !panes.iter().any(|pane| self.should_stop(pane, cx))
            || !self
                .profile
                .read(cx)
                .preferences
                .settings
                .confirm_before_closing_working_chat
        {
            self.close_validated(panes, window, cx);
            return;
        }
        let question = if panes.len() > 1 {
            crate::confirm::Question::StopTab
        } else {
            crate::confirm::Question::StopChat
        };
        crate::confirm::ask(question, window, cx, move |this, suppress, w, cx| {
            if suppress {
                this.profile.update(cx, |profile, _| {
                    profile
                        .preferences
                        .settings
                        .confirm_before_closing_working_chat = false;
                    profile.save();
                });
            }
            this.close_validated(panes, w, cx);
        });
    }

    fn close_validated(&mut self, panes: Vec<Pane>, window: &mut Window, cx: &mut Context<Self>) {
        let mut local_change = false;
        for original in panes {
            let Some(pane) = self.nav.pane(&original.id).cloned() else {
                continue;
            };
            let Some(ws) = self.nav.workspace(&pane.workspace_id) else {
                continue;
            };
            if !can_close(ws, &original, &pane) {
                continue;
            }
            if crate::layout::LocalTab::matches(&pane) {
                self.state.local_tabs.retain(|tab| tab.id != pane.id);
                local_change = true;
            } else {
                let stop = self.should_stop(&pane, cx);
                let closed = ClosedPane::capture(self, &pane);
                self.close_server_pane(pane, stop, closed, window, cx);
            }
        }
        if local_change {
            self.reconcile(window, cx);
            self.show(true, window, cx);
            self.save(cx);
        }
    }

    pub(super) fn close_deleted_file(
        &mut self,
        original: Pane,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(pane) = self.nav.pane(&original.id) else {
            return;
        };
        let Some(ws) = self.nav.workspace(&pane.workspace_id) else {
            return;
        };
        if !can_close(ws, &original, pane)
            || !matches!(pane.pane_type.as_str(), "file" | "markdown")
        {
            return;
        }
        self.close_server_pane(pane.clone(), false, None, window, cx);
    }

    fn close_server_pane(
        &mut self,
        pane: Pane,
        stop: bool,
        closed: Option<ClosedPane>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let client = self.client.clone();
        let path = format!(
            "/v1/workspaces/{}/panes/{}/close",
            segment(&pane.workspace_id),
            segment(&pane.id)
        );
        let terminal = self.terminal_view(&pane);
        let cancel = pane.session_id().filter(|_| stop).and_then(|id| {
            Some((
                self.session_client(pane.resource_server_id.as_deref())?,
                format!("/v1/sessions/{}/cancel", segment(id)),
            ))
        });
        run_in(
            window,
            cx,
            async move {
                client.post::<Value>(&path, &json!({})).await?;
                let mut stopped = true;
                if let Some((owner, route)) = cancel {
                    stopped = owner
                        .post::<Value>(&route, &json!({"clientActionId": Uuid::new_v4()}))
                        .await
                        .is_ok();
                }
                Ok(stopped)
            },
            move |this, result, window, cx| {
                this.finish_plugin_close(&pane.id, result.is_ok(), window, cx);
                if let Err(e) = result {
                    this.notice = Some(format!("{e:#}"));
                    return;
                }
                if matches!(result, Ok(false)) {
                    this.notice =
                        Some("The pane closed, but the agent could not be stopped.".into());
                }
                this.close_terminal(&pane, terminal, cx);
                if this.nav.pane(&pane.id).is_some_and(|current| {
                    this.nav
                        .workspace(&pane.workspace_id)
                        .is_none_or(|ws| !can_close(ws, &pane, current))
                }) {
                    this.refresh();
                    return;
                }
                this.nav.panes.retain(|item| item.id != pane.id);
                if let Some(closed) = closed {
                    this.remember_closed(closed);
                }
                this.reconcile(window, cx);
                this.show(true, window, cx);
                this.save(cx);
            },
        )
        .detach();
    }

    pub(super) fn change_archive(
        &mut self,
        id: String,
        archive: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !archive {
            self.set_archived(id, false, window, cx);
            return;
        }
        let choices = vec![
            Item::new("Cancel", ""),
            Item::new("Archive Workspace", "").icon(IconName::Archive),
        ];
        let picker = cx.new(|cx| Picker::new("Archive workspace?", choices, window, cx));
        cx.subscribe_in(&picker, window, move |this, _, event: &Pick, window, cx| {
            this.dismiss(window, cx);
            if matches!(event, Pick::Selected(1)) {
                this.will_archive(&id, window, cx);
                this.set_archived(id.clone(), true, window, cx);
            }
        })
        .detach();
        self.overlay = Some(Overlay::new(picker, 380., 132.));
        cx.notify();
    }

    fn set_archived(&self, id: String, archive: bool, window: &mut Window, cx: &mut Context<Self>) {
        let path = format!("/v1/workspaces/{}", segment(&id));
        let client = self.client.clone();
        run_in(
            window,
            cx,
            async move {
                if archive {
                    client
                        .post::<Value>(&format!("{path}/archive"), &json!({}))
                        .await
                } else {
                    client
                        .patch::<Value>(&path, &json!({"isArchived":false}))
                        .await
                }
            },
            move |this, result, _, _| {
                if let Err(e) = result {
                    this.notice = Some(format!("{e:#}"));
                    return;
                }
                this.refresh();
            },
        )
        .detach();
    }
}

pub(super) fn is_primary(ws: &desktop_core::navigation::Workspace, pane: &Pane) -> bool {
    pane.workspace_id.eq_ignore_ascii_case(&ws.id)
        && pane
            .resource_server_id
            .as_deref()
            .is_none_or(|origin| origin == ws.server_id)
        && pane
            .session_id()
            .zip(ws.main_session_id.as_deref())
            .is_some_and(|(id, main)| id.eq_ignore_ascii_case(main))
}

fn can_close(ws: &desktop_core::navigation::Workspace, original: &Pane, current: &Pane) -> bool {
    !ws.is_archived
        && !is_primary(ws, current)
        && ws.id == current.workspace_id
        && current.resource_kind == original.resource_kind
        && current.resource_server_id == original.resource_server_id
        && current.workspace_id == original.workspace_id
        && current.id == original.id
        && current.provider_id == original.provider_id
        && current.pane_type == original.pane_type
        && current.resource_id == original.resource_id
}

fn working_chat(session: &desktop_core::navigation::Session) -> bool {
    session.sidebar_state == "inProgress"
        && !session.is_archived
        && (session.is_detached || session.created_by_agent_id.is_none())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn picker_resources_keep_a_directory_marker_across_different_pane_checkouts() {
        for (root, path) in [
            ("/tmp/work", "/tmp/work/"),
            ("/tmp/work/", "/tmp/work/"),
            ("/", "/"),
            (r"C:\repo", r"C:\repo\"),
            ("C:/work", "C:/work/"),
            (r"\\host\share", r"\\host\share\"),
        ] {
            let tab = Tab::file_picker(root);
            assert_eq!(tab.title, "Open File");
            assert_eq!(tab.resource.as_deref(), Some(path));
        }
    }

    #[test]
    fn confirmation_never_closes_the_main_chat_or_a_replaced_resource() {
        let mut ws:desktop_core::navigation::Workspace=serde_json::from_value(json!({
            "id":"w","projectId":"p","serverId":"host","name":"Workspace","handle":"dev","createdAt":"",
            "isArchived":false,"mainSessionId":"main"
        })).unwrap();
        let side:Pane=serde_json::from_value(json!({
            "id":"tab","workspaceId":"w","title":"Chat","providerId":"codevisor","paneType":"chat",
            "revision":1,"createdAt":"","resourceKind":"session","resourceId":"side","resourceServerId":"host"
        })).unwrap();
        assert!(can_close(&ws, &side, &side));
        let mut other = side.clone();
        other.resource_server_id = Some("elsewhere".into());
        assert!(!can_close(&ws, &side, &other));
        other = side.clone();
        other.resource_kind = None;
        assert!(!can_close(&ws, &side, &other));
        other = side.clone();
        other.resource_id = Some("main".into());
        assert!(!can_close(&ws, &other, &other));
        ws.is_archived = true;
        assert!(!can_close(&ws, &side, &side));
        ws.is_archived = false;
        ws.id = "other".into();
        assert!(!can_close(&ws, &side, &side));
    }

    #[test]
    fn closing_an_agent_owned_chat_does_not_interrupt_its_owner() {
        let mut session = serde_json::from_value(json!({
            "id":"chat","projectId":"project","title":"Chat", "harnessId":"harness",
            "createdAt":"", "sidebarState":"inProgress", "createdByAgentId":"owner"
        }))
        .unwrap();
        assert!(!working_chat(&session));
        session.is_detached = true;
        assert!(working_chat(&session));
        session.is_detached = false;
        session.created_by_agent_id = None;
        assert!(working_chat(&session));
        session.sidebar_state = "idle".into();
        assert!(!working_chat(&session));
    }

    #[test]
    fn review_identity_ignores_viewed_files_and_comparison_but_respects_target() {
        let mut tab = Tab::new("review", "Changes");
        let mut pane: Pane = serde_json::from_value(json!({
            "id": "review", "workspaceId":"ws", "providerId":"codevisor",
            "paneType":"review", "title":"Changes", "revision": 2, "createdAt":"2026-01-01",
            "metadata":json!({"schemaVersion":1, "path":"foo", "viewed":["bar"]}).to_string(),
        }))
        .unwrap();
        assert!(!tab.matches_file(&pane));
        tab.metadata = Some(json!({"path":"foo"}).to_string());
        assert!(tab.matches_file(&pane));
        pane.provider_id = "other".into();
        assert!(!tab.matches_file(&pane));
    }

    #[test]
    fn resources_are_typed_and_omitted_for_new_chats() {
        assert_eq!(
            Tab::new("chat", "Side Chat").body(),
            json!({"providerId":"codevisor","paneType":"chat","title":"Side Chat"})
        );
        let terminal = Tab::terminal().body();
        assert_eq!(terminal["resourceKind"], "terminal");
        assert!(Uuid::parse_str(terminal["resourceId"].as_str().unwrap()).is_ok());
        assert_ne!(terminal["resourceId"], Tab::terminal().body()["resourceId"]);
    }
}
