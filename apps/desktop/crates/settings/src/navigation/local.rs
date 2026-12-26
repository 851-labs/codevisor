use super::*;

pub struct LocalNavigation {
    history: History,
    shortcuts: Option<(Entity<InputState>, gpui::ScrollHandle)>,
}

impl History {
    pub(crate) fn forget_projects(&mut self) {
        *self = self.map_pages(|page| {
            Some(match page {
                Page::Project(_) => Page::Tab(Projects),
                other => other.clone(),
            })
        });
    }

    fn local_pages(&self) -> Self {
        self.map_pages(|page| match page.tab() {
            Voice => None,
            tab => Some(Page::Tab(tab)),
        })
    }

    pub(super) fn map_pages(&self, map: impl Fn(&Page) -> Option<Page>) -> Self {
        let current = map(&self.current).unwrap_or_default();
        let stack = |pages: &[Page]| {
            let mut pages: Vec<_> = pages.iter().filter_map(&map).collect();
            pages.dedup();
            if pages.last() == Some(&current) {
                pages.pop();
            }
            pages
        };
        Self {
            back: stack(&self.back),
            forward: stack(&self.forward),
            current,
        }
    }
}

impl SettingsPane {
    pub fn retire_machine(&mut self, cx: &mut Context<Self>) -> LocalNavigation {
        let saved = LocalNavigation {
            history: self.history.local_pages(),
            shortcuts: (self.current_tab() == Shortcuts && !self.clear_search)
                .then(|| (self.search.clone(), self.scroll.clone())),
        };
        self.history = History::default();
        self.set_machine_routes("", Vec::new(), cx);
        self.screen = None;
        self.set_voice_client(None, cx);
        self.set_update_cloud(None, cx);
        self.loading = None;
        self.poll = None;
        self.machine = None;
        saved
    }

    pub fn restore_navigation(
        &mut self,
        saved: LocalNavigation,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.history = saved.history;
        self.open_current(cx);
        if let Some((search, scroll)) = saved.shortcuts {
            self.clear_search = false;
            self.focus_pending = !search.read(cx).focus_handle(cx).is_focused(window);
            self.search = search;
            self.scroll = scroll;
            Self::observe_search(&self.search, cx);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_local_project_owner_change_discards_details_on_both_sides_of_history() {
        let mut history = History::default();
        history.visit(Page::Tab(Projects));
        history.visit(Page::Project("earlier".into()));
        history.visit(Page::Tab(Shortcuts));
        history.visit(Page::Project("open".into()));
        history.visit(Page::Project("next".into()));
        history.visit(Page::Tab(Account));
        assert!(history.travel(true));
        assert!(history.travel(true));
        history.forget_projects();
        assert_eq!(history.current, Page::Tab(Projects));
        assert_eq!(
            history.back,
            [
                Page::Tab(General),
                Page::Tab(Projects),
                Page::Tab(Shortcuts)
            ]
        );
        assert_eq!(history.forward, [Page::Tab(Account)]);
    }

    #[test]
    fn a_lost_connection_keeps_tab_navigation_but_forgets_machine_specific_destinations() {
        let mut history = History::default();
        history.visit(Page::Tab(Projects));
        history.visit(Page::Project("old checkout".into()));
        history.visit(Page::Tab(Voice));
        history.visit(Page::Tab(Shortcuts));
        history.visit(Page::Tab(Plugins));
        history.visit(Page::Catalog);
        history.visit(Page::Plugin("old installation".into()));
        for _ in 0..3 {
            assert!(history.travel(true));
        }
        let mut local = history.local_pages();
        assert_eq!(local.current, Page::Tab(Shortcuts));
        assert_eq!(local.back, [Page::Tab(General), Page::Tab(Projects)]);
        assert_eq!(local.forward, [Page::Tab(Plugins)]);
        assert!(local.travel(false));
        assert_eq!(local.current, Page::Tab(Plugins));
        assert!(!local.travel(false));
    }

    #[test]
    fn a_detail_reopens_at_its_tab_without_adjacent_duplicate_history() {
        let mut history = History::default();
        history.visit(Page::Tab(Harnesses));
        history.visit(Page::Harness("old machine".into()));
        history.visit(Page::Harness("other machine".into()));
        assert!(history.travel(true));
        let mut local = history.local_pages();
        assert_eq!(local.current, Page::Tab(Harnesses));
        assert_eq!(local.buttons(false), (true, false));
        assert!(local.travel(true));
        assert_eq!(local.current, Page::Tab(General));
    }

    #[test]
    fn a_hidden_voice_tab_cannot_return_through_history() {
        let mut history = History::default();
        history.visit(Page::Tab(Voice));
        let local = history.local_pages();
        assert_eq!(local.current, Page::Tab(General));
        assert_eq!(local.buttons(false), (false, false));
    }
}
