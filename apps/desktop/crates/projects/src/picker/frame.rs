use super::{Entry, Page, Peers, PickerTarget, ProjectPicker};
use anyhow::{Context as _, Result, ensure};
use desktop_core::Client;
use gpui::{App, Focusable, Window};

impl ProjectPicker {
    pub fn projects_frame_ready(&self, client: &Client, window: &Window, cx: &App) -> Result<bool> {
        ensure!(
            matches!(self.entry, Entry::Menu(PickerTarget::Projects(_)))
                && matches!(self.page, Page::Projects),
            "Expected the New Chat project picker."
        );
        if !self.frame_catalog_ready(client)? {
            return Ok(false);
        }

        let search = self.search.read(cx);
        let focus = self.search.focus_handle(cx);
        ensure!(
            focus.is_focused(window)
                && search.is_editable()
                && !search.is_composing()
                && search.value().is_empty(),
            "The project search field changed during capture."
        );

        let visible = window.fully_visible_bounds();
        let field = search.input_bounds();
        let result = self.frame_result()?;
        let list = &self.choices.matches.scroll;
        let viewport = list.viewport_bounds().intersect(&visible);
        Ok(focus.is_rendered(window)
            && !field.is_empty()
            && visible.contains(&field.center())
            && list
                .bounds_for_item(result)
                .is_some_and(|row| !row.is_empty() && viewport.contains(&row.center())))
    }

    fn frame_catalog_ready(&self, client: &Client) -> Result<bool> {
        ensure!(
            client.is_worktree_preview()
                && self.connection_id() == Some(client.connection_id())
                && self.routes.peers().is_empty(),
            "The project picker lost its worktree connection."
        );
        ensure!(
            self.error.is_none() && !matches!(self.peers, Peers::Loaded { partial: true }),
            "Could not load the worktree project catalog."
        );
        if self.busy() || matches!(self.peers, Peers::Unloaded) {
            return Ok(false);
        }
        ensure!(
            client.matches_server(self.machine_id(), self.routes.current.installation(), None),
            "The project catalog did not come from the verified worktree."
        );
        Ok(true)
    }

    fn frame_result(&self) -> Result<usize> {
        if self.catalog.projects.is_empty() {
            return Ok(0);
        }
        let machine = self.machine_id();
        let matches = &self.choices.matches;
        (0..matches.len())
            .find(|&position| {
                matches
                    .row(position)
                    .and_then(|index| self.choices.rows.get(index))
                    .is_some_and(|row| row.member(machine).is_some())
            })
            .context("The worktree projects are missing from the picker.")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::routes::Routes;
    use desktop_core::navigation::Machine;
    use gpui::{Context, Task, TestAppContext};
    use serde_json::json;
    use std::rc::Rc;

    fn worktree() -> (Machine, Client) {
        let machine = serde_json::from_value(json!({
            "id":"desk", "machineId":"install", "name":"Studio", "version":"1", "platform":"linux"
        }))
        .unwrap();
        let client = Client::read_only_worktree(1375, 27, "boot".into()).unwrap();
        client.bind_local(&machine).unwrap();
        (machine, client)
    }

    fn empty_picker(
        source: &(Machine, Client),
        window: &mut Window,
        cx: &mut Context<ProjectPicker>,
    ) -> ProjectPicker {
        let (machine, client) = source;
        let mut picker = ProjectPicker::open(
            client.clone(),
            &machine.id,
            PickerTarget::Projects(None),
            window,
            cx,
        );
        picker.loading = None;
        let (routes, _) = Routes::pinned_pair(source.clone(), source.clone()).unwrap();
        picker.routes = routes;
        picker.load_peers(window, cx);
        picker
    }

    #[test]
    fn even_an_empty_catalog_requires_a_focused_search_and_a_rendered_list() {
        let source = worktree();
        let client = &source.1;
        let mut app = TestAppContext::single();
        app.update(gpui_component::init);
        let (picker, cx) = app.add_window_view(|window, cx| {
            let picker = empty_picker(&source, window, cx);
            assert!(!picker.projects_frame_ready(client, window, cx).unwrap());
            picker
        });
        cx.update(|window, cx| {
            window.draw(cx).clear(cx);
            let view = picker.read(cx);
            assert!(view.projects_frame_ready(client, window, cx).unwrap());
            assert!(
                view.projects_frame_ready(&worktree().1, window, cx)
                    .is_err()
            );
            window.blur(cx);
            assert!(
                picker
                    .read(cx)
                    .projects_frame_ready(client, window, cx)
                    .is_err()
            );
        });
    }

    #[test]
    fn the_initial_no_project_row_cannot_stand_in_for_a_loaded_project() {
        let source = worktree();
        let client = &source.1;
        let mut app = TestAppContext::single();
        app.update(gpui_component::init);
        let (picker, cx) = app.add_window_view(|window, cx| empty_picker(&source, window, cx));
        let project = serde_json::from_value(json!({
            "id":"garden", "name":"Garden", "createdAt":"2026-01-01",
            "locations":[{"serverId":"desk", "folderPath":"/src/garden"}]
        }))
        .unwrap();
        cx.update(|window, cx| {
            window.draw(cx).clear(cx);
            picker.update(cx, |picker, cx| {
                assert!(picker.projects_frame_ready(client, window, cx).unwrap());
                Rc::make_mut(&mut picker.catalog).adopt(&project);
                assert!(picker.projects_frame_ready(client, window, cx).is_err());
                picker.reindex(cx);
                cx.notify();
                assert!(!picker.projects_frame_ready(client, window, cx).unwrap());
            });
        });
        cx.update(|window, cx| {
            window.draw(cx).clear(cx);
            assert!(
                picker
                    .read(cx)
                    .projects_frame_ready(client, window, cx)
                    .unwrap()
            );
        });
    }

    #[test]
    fn a_visible_list_cannot_hide_a_pending_partial_failed_or_unverified_catalog() {
        let source = worktree();
        let client = &source.1;
        let mut app = TestAppContext::single();
        app.update(gpui_component::init);
        let (picker, cx) = app.add_window_view(|window, cx| empty_picker(&source, window, cx));
        cx.update(|window, cx| {
            window.draw(cx).clear(cx);
            picker.update(cx, |picker, cx| {
                let ready = |view: &ProjectPicker| view.projects_frame_ready(client, window, cx);
                assert!(ready(picker).unwrap());
                picker.loading = Some(Task::ready(()));
                assert!(!ready(picker).unwrap());
                picker.loading = None;
                picker.peers = Peers::Loading {
                    _task: Task::ready(()),
                };
                assert!(!ready(picker).unwrap());
                picker.peers = Peers::Unloaded;
                assert!(!ready(picker).unwrap());
                picker.error = Some("Unavailable".into());
                assert!(ready(picker).is_err());
                picker.error = None;
                picker.peers = Peers::Loaded { partial: true };
                assert!(ready(picker).is_err());
                picker.peers = Peers::Loaded { partial: false };
                picker.routes = Routes::new(client.clone(), Some(source.0.id.clone()));
                assert!(ready(picker).is_err());
            });
        });
    }
}
