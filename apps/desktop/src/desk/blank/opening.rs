use super::{Content, Desk, LocalTab};
use desktop_core::navigation::{Navigation, Pane, Workspace};
use gpui::Context;
use std::collections::HashMap;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Progress {
    Opening,
    Checking,
}

impl Progress {
    pub(super) fn label(self) -> &'static str {
        match self {
            Self::Opening => "Opening tab…",
            Self::Checking => "Checking tab…",
        }
    }
}

#[derive(Default)]
pub(in crate::desk) struct Openings(HashMap<String, Progress>);

impl Openings {
    pub(super) fn progress(&self, id: &str) -> Option<Progress> {
        self.0.get(id).copied()
    }

    fn writing(&self, id: &str) -> bool {
        self.progress(id) == Some(Progress::Opening)
    }

    pub(in crate::desk) fn reserved(&self, id: &str) -> bool {
        self.0.contains_key(id)
    }

    fn begin(&mut self, workspace: &str, id: &str, current: Option<&Pane>) -> bool {
        if self.reserved(id) {
            return false;
        }
        if let Some(pane) = current {
            if pane.id != id || pane.workspace_id != workspace || !LocalTab::is_blank(pane) {
                return false;
            }
            self.0.insert(id.to_owned(), Progress::Opening);
        }
        true
    }

    fn accepts(&self, owner: &Workspace, id: &str, nav: &Navigation, pane: &Pane) -> bool {
        if pane.workspace_id != owner.id
            || pane.id != id
            || LocalTab::matches(pane)
            || !crate::desk::reconcile::supported(pane)
            || nav.workspace(&owner.id).is_none_or(|ws| {
                ws.is_archived
                    || ws.server_id != owner.server_id
                    || ws.project_id != owner.project_id
                    || ws.created_at != owner.created_at
            })
        {
            return false;
        }
        let mut claims = nav.panes.iter().filter(|p| p.id.eq_ignore_ascii_case(id));
        let current = claims.next();
        if claims.next().is_some() {
            return false;
        }
        match current {
            None => !self.reserved(id),
            Some(current) => {
                current == pane
                    || self.writing(id)
                        && current.id == id
                        && current.workspace_id == owner.id
                        && LocalTab::is_blank(current)
            }
        }
    }

    fn finish(&mut self, id: &str, confirmed: bool) -> bool {
        let Some(entry) = self.0.get_mut(id) else {
            return false;
        };
        if confirmed {
            self.0.remove(id);
        } else {
            *entry = Progress::Checking;
        }
        true
    }

    fn checked(&mut self) -> impl Iterator<Item = String> + '_ {
        self.0
            .extract_if(|_, state| *state == Progress::Checking)
            .map(|(id, _)| id)
    }
}

impl Desk {
    pub(in crate::desk) fn begin_tab_write(
        &mut self,
        workspace: &str,
        id: &str,
        cx: &mut Context<Self>,
    ) -> Option<Workspace> {
        let owner = self.tab_workspace(workspace)?.clone();
        let current = self.nav.pane(id);
        if current.is_some()
            && (self.state.selected.as_deref() != Some(workspace) || self.current() != current)
            || !self.opening_tabs.begin(workspace, id, current)
        {
            return None;
        }
        if self.opening_tabs.writing(id) {
            self.update_blank(id, cx);
        }
        Some(owner)
    }

    pub(in crate::desk) fn checking_tab_write(
        &mut self,
        owner: &Workspace,
        id: &str,
        response: Option<&Pane>,
        cx: &mut Context<Self>,
    ) -> bool {
        let confirmed = response.is_some_and(|pane| {
            self.tab_workspace(&owner.id).is_some()
                && self.opening_tabs.accepts(owner, id, &self.nav, pane)
        });
        let reserved = self.opening_tabs.finish(id, confirmed);
        if reserved {
            self.update_blank(id, cx);
        }
        if !confirmed && (reserved || response.is_some()) {
            self.refresh();
            return true;
        }
        false
    }

    pub(in crate::desk) fn checked_tab_writes(&mut self, cx: &mut Context<Self>) {
        for id in self.opening_tabs.checked().collect::<Vec<_>>() {
            self.update_blank(&id, cx);
        }
    }

    fn update_blank(&self, id: &str, cx: &mut Context<Self>) {
        if let Some(Content::Blank(view)) = self.views.get(id) {
            view.update(cx, |blank, cx| {
                blank.retry = blank.progress == Some(Progress::Checking);
                blank.progress = self.opening_tabs.progress(id);
                cx.notify();
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{Openings, Progress};
    use desktop_core::navigation::{Navigation, Pane};
    use serde_json::json;

    fn blank(id: &str) -> Pane {
        serde_json::from_value(json!({
            "workspaceId":"workspace","id":id,"providerId":"desktop-local","paneType":"new-tab",
            "revision":0,"createdAt":"","title":"New tab"
        }))
        .unwrap()
    }

    #[test]
    fn a_second_choice_cannot_overwrite_an_opening_side_chat() {
        let mut tabs = Openings::default();
        let pane = blank("a");
        assert!(tabs.begin("workspace", "a", Some(&pane)));
        assert!(tabs.writing("a"));
        assert!(!tabs.begin("workspace", "a", Some(&pane)));
        assert!(!tabs.begin("workspace", "a", None));
        assert!(tabs.begin("workspace", "b", Some(&blank("b"))));
        assert!(tabs.finish("a", true));
        assert_eq!(tabs.progress("a"), None);
        assert!(tabs.writing("b"));
    }

    #[test]
    fn a_failed_conversion_waits_for_navigation_before_retrying() {
        let mut tabs = Openings::default();
        let pane = blank("a");
        assert!(tabs.begin("workspace", "a", Some(&pane)));
        assert!(tabs.begin("workspace", "b", Some(&blank("b"))));
        assert!(tabs.finish("a", false));
        assert!(!tabs.writing("a"));
        assert_eq!(tabs.progress("a"), Some(Progress::Checking));
        assert!(tabs.reserved("a"));
        assert!(!tabs.begin("workspace", "a", Some(&pane)));
        assert_eq!(tabs.checked().collect::<Vec<_>>(), ["a"]);
        assert!(!tabs.reserved("a"));
        assert!(tabs.writing("b"));
        assert!(tabs.begin("workspace", "a", Some(&pane)));
        assert_eq!(tabs.checked().count(), 0);
        assert!(tabs.writing("a"));
    }

    #[test]
    fn a_conversion_accepts_the_owned_picker_or_its_exact_echo_but_never_restores_stale_state() {
        let mut nav = Navigation::default();
        nav.workspaces.push(
            serde_json::from_value(json!({
                "id":"workspace","name":"Home","handle":"chat","projectId":"project",
                "serverId":"host","isArchived":false,"createdAt":"now"
            }))
            .unwrap(),
        );
        let owner = nav.workspaces[0].clone();
        let mut tabs = Openings::default();
        nav.panes.push(blank("a"));
        assert!(tabs.begin("workspace", "a", nav.pane("a")));
        let mut result = blank("a");
        result.provider_id = "codevisor".into();
        result.pane_type = "chat".into();
        result.revision = 1;
        assert!(tabs.accepts(&owner, "a", &nav, &result));
        assert!(!tabs.accepts(&owner, "b", &nav, &result));
        nav.panes[0] = result.clone();
        assert!(tabs.accepts(&owner, "a", &nav, &result));
        nav.panes.push(blank("A"));
        assert!(!tabs.accepts(&owner, "a", &nav, &result));
        nav.panes.pop();
        nav.panes[0].revision += 1;
        assert!(!tabs.accepts(&owner, "a", &nav, &result));
        nav.panes.clear();
        assert!(!tabs.accepts(&owner, "a", &nav, &result));
        nav.panes.push(blank("a"));
        nav.panes[0].workspace_id = "other".into();
        assert!(!tabs.accepts(&owner, "a", &nav, &result));
        nav.panes[0] = blank("a");
        for change in 0..5 {
            nav.workspaces[0] = owner.clone();
            match change {
                0 => nav.workspaces[0].is_archived = true,
                1 => nav.workspaces[0].server_id = "other".into(),
                2 => nav.workspaces[0].project_id = "other".into(),
                3 => nav.workspaces[0].created_at = "later".into(),
                _ => nav.workspaces.clear(),
            }
            assert!(!tabs.accepts(&owner, "a", &nav, &result), "change {change}");
        }
    }

    #[test]
    fn reservations_are_for_matching_local_blanks_only() {
        let mut tabs = Openings::default();
        let mut pane = blank("a");
        assert!(!tabs.begin("another", "a", Some(&pane)));
        assert!(!tabs.begin("workspace", "b", Some(&pane)));
        pane.provider_id = "codevisor".into();
        pane.pane_type = "chat".into();
        assert!(!tabs.begin("workspace", "a", Some(&pane)));
        assert!(tabs.begin("workspace", "fresh", None));
        assert!(!tabs.finish("fresh", false));
        assert!(tabs.0.is_empty());
    }
}
