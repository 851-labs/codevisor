use super::{Desk, Pane, Placement, Tab};
use crate::layout::runner::RunnerContent;
use gpui::{Context, Window};
use uuid::Uuid;

impl Tab {
    fn runner_content(self, placement: &Placement) -> Option<RunnerContent> {
        if self.provider != "codevisor"
            || self.resource_server_id.is_some()
            || self.checkout_id.is_some()
            || self.link.is_some()
            || !matches!(placement, Placement::Focus(_) | Placement::Reopen(_))
        {
            return None;
        }
        match (
            self.kind.as_str(),
            self.resource_kind.as_deref(),
            self.resource,
            self.metadata,
        ) {
            ("file", Some("file"), Some(path), None) => Some(RunnerContent::File(path)),
            ("review", None, None, None) => Some(RunnerContent::Review(None)),
            ("review", None, None, Some(metadata)) => {
                RunnerContent::review(&metadata, matches!(placement, Placement::Reopen(_)))
            }
            ("terminal", Some("terminal"), Some(key), None) if Uuid::parse_str(&key).is_ok() => {
                Some(RunnerContent::Terminal)
            }
            _ => None,
        }
    }
}

impl Desk {
    pub(super) fn open_runner_tab(
        &mut self,
        workspace: &str,
        id: &str,
        tab: Tab,
        placement: Placement,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let pane = tab
            .runner_content(&placement)
            .and_then(|content| self.write_runner_tab(workspace, id, content, None));
        let Some(pane) = pane else {
            self.browser_tabs.take_popup(id);
            self.finish_plugin_open(id, None, window, cx);
            if let Placement::Reopen(closed) = placement {
                self.remember_closed(*closed);
            }
            self.notice = Some("This pane cannot be opened on this machine.".into());
            cx.notify();
            return;
        };
        self.reconcile(window, cx);
        self.place_pane(&pane, placement, true, window, cx);
    }

    pub(in crate::desk) fn write_runner_file(
        &mut self,
        ws: &str,
        id: &str,
        path: &str,
        original: Option<&Pane>,
    ) -> Option<Pane> {
        self.write_runner_tab(ws, id, RunnerContent::File(path.into()), original)
    }

    pub(in crate::desk) fn write_runner_review(
        &mut self,
        original: &Pane,
        metadata: &str,
    ) -> Option<Pane> {
        self.write_runner_tab(
            &original.workspace_id,
            &original.id,
            RunnerContent::review(metadata, false)?,
            Some(original),
        )
    }

    fn write_runner_tab(
        &mut self,
        ws: &str,
        id: &str,
        content: RunnerContent,
        original: Option<&Pane>,
    ) -> Option<Pane> {
        if !self.client.is_runner() || self.client.runner_device()? != self.machine.id {
            return None;
        }
        self.state
            .runner_tabs
            .write(&self.machine.id, &mut self.nav, ws, id, content, original)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::layout::runner::RunnerTabs;
    use desktop_core::navigation::Navigation;
    use serde_json::{Value, json};

    fn navigation() -> Navigation {
        let mut nav = Navigation::default();
        nav.workspaces.push(
            serde_json::from_value(json!({
                "id":"ws", "serverId":"host", "projectId":"project", "handle":"work",
                "name":"Work", "rootDirectory":"/work", "isArchived":false, "createdAt":""
            }))
            .unwrap(),
        );
        nav
    }

    #[test]
    fn shortcut_tabs_project_as_the_file_picker_targeted_review_and_owned_shell() {
        let mut nav = navigation();
        let mut tabs = RunnerTabs::default();
        let mut open = |id: &str, tab: Tab| {
            let content = tab.runner_content(&Placement::Focus(None)).unwrap();
            tabs.write("host", &mut nav, "ws", id, content, None)
                .unwrap()
        };
        let picker = Tab::file_picker("/work");
        let file = open("eda6639b-f7d3-4930-bda0-b0750b478588", picker.clone());
        assert!(picker.matches_file(&file, "/work"));

        let mut changes = Tab::new("review", "Changes");
        let all = open("3880f719-508e-4fa1-b8d3-4a3c1f8dd09e", changes.clone());
        changes.metadata = Some(json!({"schemaVersion":1,"path":"/work/a"}).to_string());
        let single = open("38aed836-a5cd-4459-b51c-693dea23ee2f", changes.clone());
        assert!(changes.matches_file(&single, "/work"));
        assert!(!changes.matches_file(&all, "/work"));

        let shell = open("c2570e14-49fd-42ac-b4e5-07c73b29ff7e", Tab::terminal());
        let key = super::super::terminal_key(&shell, "host").unwrap();
        assert!(tabs.remove(&mut nav, &shell));
        let new = Tab::terminal()
            .runner_content(&Placement::Focus(None))
            .unwrap();
        let reopened = tabs
            .write(
                "host",
                &mut nav,
                "ws",
                "8448a9ad-8393-4f50-b1e4-50d8da42c7f7",
                new,
                None,
            )
            .unwrap();
        assert_ne!(super::super::terminal_key(&reopened, "host").unwrap(), key);
    }

    #[test]
    fn a_closed_review_can_reopen_with_its_comparison_and_viewed_marks() {
        let mut nav = navigation();
        let mut tabs = RunnerTabs::default();
        let mut changes = Tab::new("review", "Changes");
        let all = json!({"schemaVersion":1, "mode":"uncommitted"});
        changes.metadata = Some(all.to_string());
        let content = changes
            .clone()
            .runner_content(&Placement::Focus(None))
            .unwrap();
        let id = "3880f719-508e-4fa1-b8d3-4a3c1f8dd09e";
        let pane = tabs
            .write("host", &mut nav, "ws", id, content, None)
            .unwrap();
        let metadata =
            |pane: &Pane| serde_json::from_str::<Value>(pane.metadata.as_deref().unwrap()).unwrap();
        assert_eq!(metadata(&pane), all);

        let selected = json!({
            "schemaVersion":1, "mode":"branch", "base":"origin/main",
            "path":"/work/a", "viewed":{"a":"1..2"}
        });
        let content = RunnerContent::review(&selected.to_string(), false).unwrap();
        let updated = tabs
            .write("host", &mut nav, "ws", id, content, Some(&pane))
            .unwrap();
        assert!(tabs.remove(&mut nav, &updated));
        changes.metadata = updated.metadata;
        let content = changes.runner_content(&Placement::Focus(None)).unwrap();
        let new_id = "38aed836-a5cd-4459-b51c-693dea23ee2f";
        let reopened = tabs
            .write("host", &mut nav, "ws", new_id, content, None)
            .unwrap();
        assert_eq!(metadata(&reopened), selected);
        assert!(nav.pane(id).is_none());
        assert!(tabs.owns(&reopened));
    }

    #[test]
    fn unsupported_and_foreign_panes_cannot_become_runner_tabs() {
        let mut foreign = Tab::file_picker("/work");
        foreign.resource_server_id = Some("other".into());
        let mut checkout = Tab::terminal();
        checkout.checkout_id = Some("other".into());
        let mut external = Tab::terminal();
        external.resource = Some("chat:bg:tool".into());
        let mut metadata = Tab::new("review", "Changes");
        metadata.metadata =
            Some(json!({"schemaVersion":1, "path":"/work/a", "command":"ignored"}).to_string());
        for tab in [
            Tab::new("chat", "Side Chat"),
            Tab::browser(None),
            Tab::plugin("example", "file", "App").file("/work/a"),
            Tab::new("screen-sharing", "Screen"),
            foreign,
            checkout,
            external,
            metadata,
        ] {
            assert!(tab.runner_content(&Placement::Focus(None)).is_none());
        }
        assert!(Tab::terminal().runner_content(&Placement::Window).is_none());
    }

    #[cfg(feature = "screen")]
    #[test]
    fn a_setup_terminal_never_enters_runner_placement() {
        let (tab, placement) = Tab::desktop_setup("ignored".into());
        assert!(tab.runner_content(&placement).is_none());
    }
}
