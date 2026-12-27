use super::{Choices, Entry, Page, Peers, PickerTarget, ProjectPicker};
use crate::{
    ProjectDirectory, ProjectPreferences, Selection,
    catalog::{Catalog, Project, created},
    routes::Routes,
    setup::Draft,
    widgets::{field, focus},
};
use anyhow::{Context as _, Result, ensure};
use desktop_core::{
    Client, ConnectionId,
    navigation::{Machine, Session, Workspace},
};
use gpui::{App, AppContext as _, Entity, Focusable, Window};
use gpui_component::input::InputState;
use serde::Deserialize;
use std::{
    collections::{HashMap, HashSet},
    rc::Rc,
};
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    event_cursor: u64,
    projects: Vec<Registration>,
    sessions: Vec<Session>,
    workspaces: Vec<Workspace>,
}

#[derive(Deserialize)]
struct Registration {
    origin: Option<String>,
    #[serde(flatten)]
    project: Project,
}

pub struct FrameProject {
    pub cursor: u64,
    pub selection: Selection,
    pub directory: ProjectDirectory,
    connection: ConnectionId,
    machine: Machine,
    catalog: Rc<Catalog>,
}

impl gpui::Global for FrameProject {}

impl Snapshot {
    fn catalog(self, machine: &str) -> Catalog {
        let imports: HashSet<_> = self
            .sessions
            .iter()
            .filter(|s| s.server_id.as_deref() == Some(machine))
            .map(|s| s.project_id.as_str())
            .collect();
        let mut latest = HashMap::new();
        for workspace in self.workspaces.iter().filter(|w| w.server_id == machine) {
            if let Some(date) = created(&workspace.created_at) {
                let last = latest
                    .entry(workspace.project_id.to_ascii_lowercase())
                    .or_insert(date);
                *last = date.max(*last);
            }
        }
        let mut counts = HashMap::new();
        for Registration { project, .. } in &self.projects {
            *counts
                .entry(project.id.to_ascii_lowercase())
                .or_insert(0usize) += 1;
        }
        let mut catalog = Catalog::default();
        catalog.projects = self
            .projects
            .into_iter()
            .filter(|row| {
                row.origin.as_deref() != Some("imported")
                    || imports.contains(row.project.id.as_str())
            })
            .map(|row| row.project)
            .filter(|p| counts[&p.id.to_ascii_lowercase()] == 1)
            .filter_map(|mut p| {
                p.on_machine(machine);
                p.selectable().ok().filter(|p| p.machine() == Some(machine))
            })
            .collect();
        catalog.projects.sort_by_key(|p| {
            std::cmp::Reverse((
                latest.get(&p.id.to_ascii_lowercase()).copied(),
                p.created_at,
            ))
        });
        catalog
    }

    fn select(
        self,
        client: &Client,
        machine: &Machine,
        id: Uuid,
        locations: bool,
    ) -> Result<FrameProject> {
        let mut matches = self
            .projects
            .iter()
            .map(|row| &row.project)
            .filter(|p| Uuid::try_parse(&p.id).ok() == Some(id));
        let key = id.to_string();
        ensure!(
            matches
                .next()
                .is_some_and(|p| p.id.eq_ignore_ascii_case(&key))
                && matches.next().is_none(),
            "Expected one registered worktree project matching --project."
        );
        let cursor = self.event_cursor;
        let catalog = self.catalog(&machine.id);
        let project = catalog
            .project(&key)
            .filter(|p| p.verified_checkout() || p.can_publish())
            .context("Choose an active project with one verified local folder.")?;
        ensure!(
            !locations || project.is_git(),
            "--locations requires a Git project."
        );
        let mut draft = Draft::new(project.clone());
        if project.is_git()
            && let Some(shared) = catalog.shared_location(project)
        {
            draft.choose_location(shared);
        }
        Ok(FrameProject {
            cursor,
            selection: draft.selection(),
            directory: ProjectDirectory::from(project),
            connection: client.connection_id(),
            machine: machine.clone(),
            catalog: Rc::new(catalog),
        })
    }
}

impl ProjectPicker {
    pub async fn load_frame_project(
        client: &Client,
        machine: &Machine,
        id: Uuid,
        locations: bool,
    ) -> Result<FrameProject> {
        ensure!(
            client.is_worktree_preview() && client.is_local_installation(machine),
            "Expected the verified local worktree for --project."
        );
        let snapshot = client.get::<Snapshot>("/v1/navigation").await?;
        client.verify_connection().await?;
        snapshot.select(client, machine, id, locations)
    }

    pub fn frame_project<'a>(client: &Client, id: Uuid, cx: &'a App) -> Result<&'a FrameProject> {
        cx.try_global::<FrameProject>()
            .filter(|frame| {
                client.is_worktree_preview()
                    && client.connection_id() == frame.connection
                    && client.is_local_installation(&frame.machine)
                    && frame.selection.id.eq_ignore_ascii_case(&id.to_string())
            })
            .context("The selected project lost its verified worktree catalog.")
    }

    pub fn open_project_frame(
        client: &Client,
        target: PickerTarget,
        window: &mut Window,
        cx: &mut App,
    ) -> Result<Entity<Self>> {
        let frame = cx
            .try_global::<FrameProject>()
            .context("Missing frame project.")?;
        ensure!(
            target.selection() == Some(&frame.selection)
                && frame.connection == client.connection_id(),
            "The selected project changed before opening the picker."
        );
        let source = (frame.machine.clone(), client.clone());
        let (routes, _) = Routes::pinned_pair(source.clone(), source)?;
        let catalog = frame.catalog.clone();
        let choices = Choices::new(
            &catalog,
            &frame.machine.id,
            target.selection(),
            cx.global::<ProjectPreferences>(),
            "",
        );
        crate::menu::install(cx);
        let search = field("Search", window, cx);
        let page = if matches!(target, PickerTarget::Projects(_)) {
            focus(&search, window, cx);
            Page::Projects
        } else {
            Page::Opening
        };
        Ok(cx.new(|cx| {
            let mut picker = Self {
                routes,
                pending: None,
                entry: Entry::Menu(target),
                page,
                opening_focus: cx.focus_handle(),
                search,
                choices,
                catalog,
                loading: None,
                peers: Peers::Unloaded,
                error: None,
                parked_pointer: None,
            };
            picker.load_peers(window, cx);
            picker
        }))
    }

    pub fn projects_frame_ready(&self, client: &Client, window: &Window, cx: &App) -> Result<bool> {
        ensure!(
            matches!(self.entry, Entry::Menu(PickerTarget::Projects(_)))
                && matches!(self.page, Page::Projects),
            "Expected the New Chat project picker."
        );
        if !self.frame_catalog_ready(client, cx)? || !search_ready(&self.search, window, cx)? {
            return Ok(false);
        }
        let result = self.frame_result()?;
        let list = &self.choices.matches.scroll;
        let viewport = list
            .viewport_bounds()
            .intersect(&window.fully_visible_bounds());
        if list
            .bounds_for_item(result)
            .is_some_and(|row| !row.is_empty() && viewport.contains(&row.center()))
        {
            return Ok(true);
        }
        if !viewport.is_empty() {
            list.scroll_to_reveal_item(result);
        }
        Ok(false)
    }

    pub fn locations_frame_ready(
        &self,
        client: &Client,
        window: &Window,
        cx: &App,
    ) -> Result<bool> {
        let Entry::Menu(PickerTarget::RunLocation(selection)) = &self.entry else {
            anyhow::bail!("Expected the New Chat run-location picker.");
        };
        if !self.frame_catalog_ready(client, cx)? {
            return Ok(false);
        }
        let Page::Location(location) = &self.page else {
            anyhow::bail!("The run-location options are unavailable.");
        };
        let project = self
            .catalog
            .project(&selection.id)
            .context("Missing run-location project.")?;
        let search = location.read(cx).frame_search(project, selection)?;
        search_ready(search, window, cx)
    }

    fn frame_catalog_ready(&self, client: &Client, cx: &App) -> Result<bool> {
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
        if let Some(frame) = cx.try_global::<FrameProject>() {
            ensure!(
                frame.connection == client.connection_id()
                    && Rc::ptr_eq(&frame.catalog, &self.catalog)
                    && matches!(&self.entry, Entry::Menu(target) if target.selection() == Some(&frame.selection))
                    && self.directory(&frame.selection).as_ref() == Some(&frame.directory),
                "The selected project no longer matches the picker."
            );
        }
        Ok(true)
    }

    fn frame_result(&self) -> Result<usize> {
        let matches = &self.choices.matches;
        if let Entry::Menu(PickerTarget::Projects(Some(_))) = &self.entry {
            return (0..matches.len())
                .find(|&position| {
                    matches
                        .row(position)
                        .is_some_and(|i| self.choices.rows[i].selected)
                })
                .context("The selected project is missing from the picker.");
        }
        if self.catalog.projects.is_empty() {
            return Ok(0);
        }
        let machine = self.machine_id();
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

fn search_ready(input: &Entity<InputState>, window: &Window, cx: &App) -> Result<bool> {
    let search = input.read(cx);
    let focus = input.focus_handle(cx);
    ensure!(
        focus.is_focused(window)
            && search.is_editable()
            && !search.is_composing()
            && search.value().is_empty(),
        "The picker search field changed during capture."
    );
    let field = search.input_bounds();
    Ok(focus.is_rendered(window)
        && !field.is_empty()
        && window.fully_visible_bounds().contains(&field.center()))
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
