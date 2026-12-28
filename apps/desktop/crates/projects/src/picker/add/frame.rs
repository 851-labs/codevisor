use super::{AddProject, CloneSheet};
use crate::picker::{Entry, Page, ProjectPicker};
use desktop_core::Client;
use gpui::{App, AppContext as _, Context, Focusable, Window};

impl ProjectPicker {
    pub fn add_project_frame(
        client: Client,
        machine: &str,
        name: &str,
        clone_repository: bool,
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
        if !name.trim().is_empty() && !name.contains(char::is_control) {
            picker.routes.current.name = Some(name.into());
        }
        let catalog = Some(picker.catalog.clone());
        picker.page = Page::Add(cx.new(|cx| {
            let mut add = AddProject::from_cache(
                picker.routes.current.clone(),
                picker.routes.choices(),
                catalog,
                window,
                cx,
            );
            if clone_repository {
                let target = add.target.clone().into();
                add.page = super::Page::Git(cx.new(|cx| CloneSheet::frame(target, window, cx)));
            }
            add
        }));
        picker
    }

    pub fn empty_project_sheet_visible(
        &self,
        clone_repository: bool,
        window: &Window,
        cx: &App,
    ) -> bool {
        let Page::Add(view) = &self.page else {
            return false;
        };
        let sheet = view.read(cx);
        let focus = sheet.focus_handle(cx);
        let ready = match &sheet.page {
            super::Page::Git(git) => {
                clone_repository
                    && sheet.target.live()
                    && sheet.adding.is_none()
                    && git.read(cx).empty_frame(cx)
            }
            _ => !clone_repository && sheet.ready_for_action(),
        };
        ready
            && sheet.loading.is_none()
            && sheet.load_error.is_none()
            && sheet.recent.items.is_empty()
            && sheet.catalog.is_some()
            && focus.is_rendered(window)
            && focus.is_focused(window)
    }
}
