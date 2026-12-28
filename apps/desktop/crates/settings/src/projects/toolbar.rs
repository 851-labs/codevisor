use super::*;
use desktop_core::ConnectionId;

pub(crate) struct ProjectToolbar<'a> {
    list: &'a Projects,
    pub disabled: bool,
}

impl<'a> Ui<'a, '_> {
    pub(crate) fn project_toolbar(&self) -> Option<ProjectToolbar<'a>> {
        let pane = self.pane;
        ProjectToolbar::visible(
            &pane.history.current,
            pane.has_dialog(),
            pane.screen.as_deref(),
            pane.projects_client().map(Client::connection_id),
            self.busy(),
        )
    }
}

impl<'a> ProjectToolbar<'a> {
    fn visible(
        page: &Page,
        dialog: bool,
        screen: Option<&'a dyn Screen>,
        connection: Option<ConnectionId>,
        busy: bool,
    ) -> Option<Self> {
        if dialog || !matches!(page, Page::Tab(SettingsTab::Projects)) {
            return None;
        }
        let list = screen?.project_list()?;
        (connection == Some(list.connection)).then_some(Self {
            list,
            disabled: busy,
        })
    }

    pub(crate) fn show_search(&self, ui: &Ui) -> bool {
        listing::Entry::show_search(
            &self.list.groups,
            project_defaults::catalog(self.list.connection, ui.cx),
            &ui.query,
        )
    }

    pub(crate) fn add(&self) -> Action {
        let origin = self.target();
        Action::new(move |pane, cx| {
            let current = Ui::new(pane, cx)
                .project_toolbar()
                .and_then(|bar| bar.target());
            dispatch_add(origin, current, |event| cx.emit(event));
        })
    }

    fn target(&self) -> Option<ConnectionId> {
        (!self.disabled).then_some(self.list.connection)
    }
}

fn dispatch_add(
    origin: Option<ConnectionId>,
    current: Option<ConnectionId>,
    emit: impl FnOnce(SettingsEvent),
) {
    if origin.is_some() && origin == current {
        emit(SettingsEvent::AddProject);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn list() -> Projects {
        Projects {
            connection: Machine::fixture(&ProjectRoutes::default(), "local").connection(),
            groups: Vec::new(),
            folders: Vec::new(),
            warnings: Vec::new(),
        }
    }

    #[test]
    fn only_the_loaded_project_list_on_its_current_connection_gets_controls() {
        let list = list();
        let page = Page::Tab(SettingsTab::Projects);
        let connection = Some(list.connection);
        let screen: Option<&dyn Screen> = Some(&list);
        let detail = Page::Project("project|local|ONE".into());
        let other = Page::Tab(SettingsTab::General);
        let unavailable: &dyn Screen = &Unavailable;

        assert!(ProjectToolbar::visible(&page, false, screen, connection, false).is_some());
        for (route, dialog, loaded, client) in [
            (&page, false, None, connection),
            (&page, false, Some(unavailable), connection),
            (&page, false, screen, None),
            (&page, true, screen, connection),
            (&detail, false, screen, connection),
            (&other, false, screen, connection),
        ] {
            assert!(ProjectToolbar::visible(route, dialog, loaded, client, false).is_none());
        }
    }

    #[test]
    fn add_dispatches_once_and_never_follows_a_disabled_or_replaced_route() {
        let original = list();
        let replacement = list();
        let page = Page::Tab(SettingsTab::Projects);
        let client = Some(original.connection);
        let active = ProjectToolbar::visible(&page, false, Some(&original), client, false).unwrap();
        let busy = ProjectToolbar::visible(&page, false, Some(&original), client, true).unwrap();
        assert!(!active.disabled);
        assert!(busy.disabled);
        assert!(ProjectToolbar::visible(&page, false, Some(&replacement), client, false).is_none());
        let next = ProjectToolbar::visible(
            &page,
            false,
            Some(&replacement),
            Some(replacement.connection),
            false,
        )
        .unwrap();

        let mut events = Vec::new();
        for current in [None, busy.target(), next.target()] {
            dispatch_add(active.target(), current, |event| events.push(event));
        }
        dispatch_add(busy.target(), active.target(), |event| events.push(event));
        dispatch_add(busy.target(), busy.target(), |event| events.push(event));
        assert!(events.is_empty());

        dispatch_add(active.target(), active.target(), |event| events.push(event));
        assert_eq!(events, [SettingsEvent::AddProject]);
    }
}
