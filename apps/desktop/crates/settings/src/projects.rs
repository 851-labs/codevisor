mod branches;
mod clone_location;
mod detail;
mod model;
mod routes;
#[cfg(test)]
mod tests;
mod writes;

use super::*;
use gpui_kit_assets::IconName;
use model::{Checkout, Group};
use routes::Machine;
pub(super) use routes::ProjectRoutes;
use std::sync::{Arc, Weak};
use tokio::task::JoinSet;

const PROJECTS: &str = "/v1/projects";
const CLONE_SETTINGS: &str = "/v1/projects/clone-settings";

struct Projects {
    groups: Vec<Group>,
    folders: Vec<Arc<clone_location::Folder>>,
    warnings: Vec<String>,
}

struct Unavailable;

impl SettingsPane {
    pub fn project_changed(
        &mut self,
        connection: desktop_core::ConnectionId,
        cx: &mut Context<Self>,
    ) {
        if self.current_tab() != SettingsTab::Projects
            || !self
                .projects_client()
                .is_some_and(|client| self.project_routes.watches(client, connection))
        {
            return;
        }
        self.projects_dirty = true;
        if self.busy() || self.chooser.is_some() {
            return;
        }
        self.loading = Some(cx.spawn(async move |weak, cx| {
            cx.background_executor()
                .timer(std::time::Duration::from_millis(140))
                .await;
            let _ = weak.update(cx, |pane, cx| {
                pane.loading = None;
                pane.refresh_changed_projects(cx);
                cx.notify()
            });
        }));
    }

    pub(super) fn refresh_changed_projects(&mut self, cx: &mut Context<Self>) {
        if self.projects_dirty
            && self.current_tab() == SettingsTab::Projects
            && !self.busy()
            && self.chooser.is_none()
        {
            self.reload(cx);
        }
    }

    pub fn show_checkout(&mut self, machine: &str, project: &str, cx: &mut Context<Self>) {
        self.show_project(model::checkout_route(machine, project), cx);
    }
}

pub(super) async fn load_with_routes(
    client: &Client,
    id: Option<&String>,
    routes: &ProjectRoutes,
) -> Result<Box<dyn Screen>> {
    let Ok((machines, mut warnings)) = routes.machines(client).await else {
        routes.check()?;
        return Ok(Box::new(Unavailable));
    };
    let list = id.is_none();
    let jobs = machines.into_iter().map(|machine| async move {
        let (projects, settings) = tokio::join!(Checkout::load(&machine), async {
            if list {
                machine.read(CLONE_SETTINGS).await.ok()
            } else {
                None
            }
        });
        (machine, projects, settings)
    });

    let mut folders = Vec::new();
    let mut checkouts = Vec::new();
    for (machine, result, settings) in parallel(jobs.collect()).await? {
        match result {
            Ok(rows) => checkouts.extend(rows),
            Err(_) => warnings.push(format!("Couldn’t load projects on {}.", machine.name())),
        }
        if list {
            folders.push(Arc::new(clone_location::Folder { machine, settings }));
        }
    }
    routes.check()?;
    let groups = Group::by_repository(checkouts);
    if let Some(id) = id {
        let group = groups.into_iter().find(|group| group.matches_route(id));
        return Ok(Box::new(detail::Detail {
            group: group.map(Arc::new),
            warnings,
        }));
    }
    Ok(Box::new(Projects {
        groups,
        folders,
        warnings,
    }))
}

impl Screen for Unavailable {
    fn body(&self, ui: &Ui) -> Div {
        let machines = Action::go(Page::Tab(SettingsTab::Machines));
        let retry = Action::new(SettingsPane::refresh);
        let line = ui
            .line(
                "Machine Unavailable",
                "Connect to a verified machine to manage projects.",
            )
            .child(ui.button("machines", "Machines…", machines))
            .child(ui.button("retry-projects", "Retry", retry));
        ui.stack().child(ui.section("", vec![line]))
    }
}

impl Screen for Projects {
    fn body(&self, ui: &Ui) -> Div {
        let mut rows: Vec<_> = self
            .groups
            .iter()
            .filter(|group| group.matches_search(&ui.query, group.sync_status(ui.cx)))
            .map(|group| group.row(ui))
            .collect();
        if rows.is_empty() {
            let message = if !ui.query.is_empty() {
                "No matching projects"
            } else if self.warnings.is_empty() {
                "No Projects"
            } else {
                "No projects available"
            };
            rows.push(ui.empty(message));
        }
        let add = Action::new(|_, cx| cx.emit(SettingsEvent::AddProject));
        let search = self.groups.len() > 6 || !ui.query.is_empty();
        let actions = ui
            .actions()
            .when(search, |bar| bar.child(ui.search().flex_1().min_w_0()))
            .child(ui.button("add-project", "Add Project…", add).primary());
        ui.stack()
            .child(actions)
            .children(warning_rows(ui, &self.warnings))
            .child(ui.section("", rows))
            .when(!self.folders.is_empty(), |body| {
                let folders = self.folders.iter().map(|folder| folder.row(ui)).collect();
                let note = ui.note("When you start a chat in a project a machine doesn’t have yet, Codevisor clones it here. If the project lives under your home folder on another machine, the same path is used when it’s free.");
                body.child(ui.section("Clone Location", folders).child(note))
            })
    }
}

impl Group {
    fn row(&self, ui: &Ui) -> Div {
        let primary = self.primary();
        let summary = primary
            .project
            .repo_key
            .as_deref()
            .map(public_repo)
            .unwrap_or_else(|| primary.location.folder_path.clone());
        let page = Page::Project(self.id.clone());
        row()
            .gap(px(10.))
            .child(icon(IconName::Folder, 17.).text_color(ui.cx.theme().muted_foreground))
            .child(
                ui.link(
                    self.id.clone(),
                    primary.project.name.clone(),
                    summary,
                    Action::go(page),
                )
                .flex_1()
                .min_w_0(),
            )
    }
}

impl Machine {
    fn icon(&self, ui: &Ui) -> impl IntoElement + use<> {
        machine_icon(self.symbol(), ui)
    }
}

fn machine_icon(symbol: Option<&str>, ui: &Ui) -> impl IntoElement + use<> {
    let symbol = match symbol {
        Some("laptopcomputer") => IconName::Laptop,
        Some("pc" | "macpro.gen3") => IconName::Computer,
        Some("macmini" | "macstudio") => IconName::HardDrive,
        Some("server.rack") => IconName::Server,
        Some("externaldrive.connected.to.line.below") => IconName::Network,
        Some("cpu") => IconName::Cpu,
        Some("cloud" | "cloud.fill") => IconName::Cloud,
        Some("globe") => IconName::Globe,
        Some("terminal") => IconName::SquareTerminal,
        Some("house") => IconName::House,
        Some("building.2") => IconName::Building2,
        Some("flask") => IconName::FlaskConical,
        _ => IconName::Monitor,
    };
    icon(symbol, 16.).text_color(ui.cx.theme().muted_foreground)
}

fn warning_rows(ui: &Ui, warnings: &[String]) -> Vec<Div> {
    if warnings.is_empty() {
        return Vec::new();
    }
    vec![
        ui.line(warnings.join("\n"), "")
            .text_color(ui.cx.theme().danger)
            .child(ui.button(
                "retry-projects",
                "Retry",
                Action::new(SettingsPane::refresh),
            )),
    ]
}

fn public_repo(url: &str) -> String {
    if let Ok(mut parsed) = url::Url::parse(url)
        && parsed.has_host()
    {
        let _ = parsed.set_password(None);
        let _ = parsed.set_username("");
        parsed.set_query(None);
        parsed.set_fragment(None);
        return parsed.into();
    }
    url.split(['?', '#'])
        .next()
        .unwrap_or_default()
        .rsplit('@')
        .next()
        .unwrap_or_default()
        .to_owned()
}

async fn parallel<T: Send + 'static>(
    jobs: Vec<impl Future<Output = T> + Send + 'static>,
) -> Result<Vec<T>> {
    const CONCURRENCY: usize = 4;
    let mut tasks = JoinSet::new();
    let mut results = Vec::with_capacity(jobs.len());
    for (index, job) in jobs.into_iter().enumerate() {
        if tasks.len() == CONCURRENCY
            && let Some(result) = tasks.join_next().await
        {
            results.push(result?);
        }
        tasks.spawn(async move { (index, job.await) });
    }
    while let Some(result) = tasks.join_next().await {
        results.push(result?);
    }
    results.sort_unstable_by_key(|(index, _)| *index);
    Ok(results.into_iter().map(|(_, value)| value).collect())
}
