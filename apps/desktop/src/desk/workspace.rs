use super::{Desk, Direction, panes::Content};
use crate::{
    overlay::Overlay,
    picker::{Item, Pick, Picker},
};
use desktop_core::{navigation::Pane, segment};
use desktop_ui::run_in;
use gpui::{Context, Window, prelude::*};
use gpui_kit_assets::IconName;
use serde_json::{Value, json};
use uuid::Uuid;

#[derive(Clone)]
pub(super) struct Tab {
    kind: String,
    title: String,
    resource: Option<String>,
    metadata: Option<String>,
    provider: String,
    resource_kind: Option<String>,
}

impl Tab {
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
        }
    }

    pub(super) fn terminal() -> Self {
        let mut tab = Self::new("terminal", "Terminal");
        tab.resource_kind = Some("terminal".into());
        tab.resource = Some(Uuid::new_v4().to_string());
        tab
    }

    pub(super) fn browser(url: Option<&str>) -> Self {
        let mut tab = Self::new("browser", "Browser");
        tab.metadata = Some(json!({"url":url}).to_string());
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
    fn body(self) -> Value {
        let mut data = json!({"providerId":self.provider,"paneType":self.kind,"title":self.title});
        for (name, value) in [
            ("resourceKind", self.resource_kind),
            ("resourceId", self.resource),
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
        let Some(workspace) = self.workspace() else {
            return;
        };
        let kind = if diff { "review" } else { "file" };
        let title = if diff {
            "Changes"
        } else if path.is_empty() {
            "Files"
        } else {
            path.rsplit(['/', '\\']).next().unwrap_or("File")
        }
        .to_owned();
        let cwd = self.nav.directory(workspace, None).unwrap_or_default();
        let path = if path.is_empty() && !diff {
            cwd.into()
        } else {
            path
        };
        let mut tab = Tab::new(kind, &title);
        if diff {
            tab.metadata = Some(json!({"schemaVersion":1,"path":path}).to_string());
        } else {
            tab.resource_kind = Some("file".into());
            tab.resource = Some(path);
        }
        let found = self
            .nav
            .panes_for(&workspace.id)
            .find(|p| {
                p.pane_type == tab.kind
                    && p.metadata == tab.metadata
                    && p.resource_id == tab.resource
            })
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
        let Some(workspace) = self.workspace() else {
            return;
        };
        let target = workspace.id.clone();
        let split = split.and_then(|direction| self.current().map(|p| (p.id.clone(), direction)));
        let id = Uuid::new_v4().to_string();
        self.upsert(target, id, tab.body(), split, window, cx);
    }

    fn upsert(
        &mut self,
        workspace: String,
        id: String,
        body: Value,
        split: Option<(String, Direction)>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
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
            move |this, result, window, cx| match result {
                Ok(pane) if this.state.selected.as_ref() == Some(&workspace) => {
                    this.nav.panes.retain(|current| current.id != pane.id);
                    this.nav.panes.push(pane.clone());
                    this.nav.normalize();
                    this.reconcile();
                    this.reveal_pane(&pane, split, window, cx);
                }
                Ok(_) => this.refresh(),
                Err(error) => this.notice = Some(format!("{error:#}")),
            },
        )
        .detach();
    }

    pub(super) fn close(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(pane) = self.current().cloned() else {
            return;
        };
        if self.workspace().is_some_and(|w| {
            w.main_session_id.as_deref() == pane.session_id() && pane.session_id().is_some()
        }) {
            self.go(None, window, cx);
            return;
        }
        let client = self.client.clone();
        let path = format!(
            "/v1/workspaces/{}/panes/{}/close",
            segment(&pane.workspace_id),
            segment(&pane.id)
        );
        let view = self.views.get(&pane.id).and_then(|c| {
            if let Content::Terminal(_, view) = c {
                Some(view.clone())
            } else {
                None
            }
        });
        run_in(
            window,
            cx,
            async move { client.post::<Value>(&path, &json!({})).await },
            move |this, result, window, cx| {
                if let Err(e) = result {
                    this.notice = Some(format!("{e:#}"));
                    return;
                }
                if let Some(view) = view {
                    let job = view.update(cx, |term, _| term.will_delete());
                    desktop_ui::run(cx, async move { job.await? }, |this, result, _| {
                        if let Err(e) = result {
                            this.notice = Some(format!("{e:#}"));
                        }
                    })
                    .detach();
                }
                this.nav.panes.retain(|item| item.id != pane.id);
                this.closed.push(pane);
                if this.closed.len() > 32 {
                    this.closed.remove(0);
                }
                this.reconcile();
                this.show(true, window, cx);
                this.save(cx);
            },
        )
        .detach();
    }

    pub(super) fn reopen(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(pane) = self.closed.pop() else {
            return;
        };
        if !self
            .nav
            .workspace(&pane.workspace_id)
            .is_some_and(|w| !w.is_archived)
        {
            return;
        }
        self.pick_workspace(&pane.workspace_id, window, cx);
        let tab = Tab {
            kind: pane.pane_type,
            title: pane.title,
            resource: pane.resource_id,
            metadata: pane.metadata,
            provider: pane.provider_id,
            resource_kind: pane.resource_kind,
        };
        self.upsert(pane.workspace_id, pane.id, tab.body(), None, window, cx);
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

impl Desk {
    pub(super) fn workspace_menu(&mut self, id: String, w: &mut Window, cx: &mut Context<Self>) {
        let archive = !self.nav.workspace(&id).is_some_and(|ws| ws.is_archived);
        let items = vec![
            Item::new(
                if self.state.pinned.contains(&id) {
                    "Unpin"
                } else {
                    "Pin"
                },
                "",
            )
            .icon(IconName::Pin),
            Item::new("Rename…", "").icon(IconName::SquarePen),
            Item::new(if archive { "Archive…" } else { "Restore" }, "").icon(IconName::Archive),
        ];
        let picker = cx.new(|cx| Picker::new("Workspace actions", items, w, cx));
        cx.subscribe_in(&picker, w, move |this, _, e: &Pick, w, cx| {
            this.dismiss(w, cx);
            match e {
                Pick::Selected(0) => this.pin(id.clone(), cx),
                Pick::Selected(1) => this.rename_workspace(&id, w, cx),
                Pick::Selected(2) => this.change_archive(id.clone(), archive, w, cx),
                _ => {}
            }
        })
        .detach();
        self.overlay = Some(Overlay::new(picker, 280., 176.));
        cx.notify();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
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
