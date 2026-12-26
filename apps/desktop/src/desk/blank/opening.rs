use super::{Content, Desk, LocalTab};
use desktop_core::navigation::Pane;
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

    pub(in crate::desk) fn writing(&self, id: &str) -> bool {
        self.progress(id) == Some(Progress::Opening)
    }

    fn begin(&mut self, workspace: &str, id: &str, current: Option<&Pane>) -> bool {
        if self.0.contains_key(id) {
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
    ) -> bool {
        if !self.opening_tabs.begin(workspace, id, self.nav.pane(id)) {
            return false;
        }
        if self.opening_tabs.writing(id) {
            self.update_blank(id, cx);
        }
        true
    }

    pub(in crate::desk) fn checking_tab_write(
        &mut self,
        workspace: &str,
        id: &str,
        response: Option<&Pane>,
        cx: &mut Context<Self>,
    ) -> bool {
        let confirmed =
            response.is_some_and(|pane| pane.workspace_id == workspace && pane.id == id);
        if self.opening_tabs.finish(id, confirmed) {
            self.update_blank(id, cx);
            if !confirmed {
                self.refresh();
                return true;
            }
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
    use desktop_core::navigation::Pane;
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
        assert!(!tabs.begin("workspace", "a", Some(&pane)));
        assert_eq!(tabs.checked().collect::<Vec<_>>(), ["a"]);
        assert!(tabs.writing("b"));
        assert!(tabs.begin("workspace", "a", Some(&pane)));
        assert_eq!(tabs.checked().count(), 0);
        assert!(tabs.writing("a"));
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
