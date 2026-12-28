use super::AddProject;
use crate::picker::{Entry, Page, ProjectPicker};
use desktop_core::Client;
use gpui::{App, AppContext as _, Context, Focusable, Window};

impl ProjectPicker {
    pub fn add_project_frame(
        client: Client,
        machine: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let mut picker = Self::unloaded(
            client,
            Some(machine.to_owned()),
            Entry::AddProject { added_id: None },
            window,
            cx,
        );
        let catalog = Some(picker.catalog.clone());
        picker.page = Page::Add(cx.new(|cx| {
            AddProject::from_cache(
                picker.routes.current.clone(),
                picker.routes.choices(),
                catalog,
                window,
                cx,
            )
        }));
        picker
    }

    pub fn empty_project_sheet_visible(&self, window: &Window, cx: &App) -> bool {
        let Page::Add(view) = &self.page else {
            return false;
        };
        let sheet = view.read(cx);
        let focus = sheet.focus_handle(cx);
        sheet.ready_for_action()
            && sheet.loading.is_none()
            && sheet.load_error.is_none()
            && sheet.recent.items.is_empty()
            && sheet.catalog.is_some()
            && focus.is_rendered(window)
            && focus.is_focused(window)
    }
}
