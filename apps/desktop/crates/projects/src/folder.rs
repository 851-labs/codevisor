use crate::{
    MissingCheckout,
    catalog::Project,
    paths,
    routes::{Route, Routes, valid_id},
};
use desktop_core::navigation;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct FolderSource {
    machine: String,
    installation: String,
    project_id: String,
    folder: String,
}

impl FolderSource {
    fn new(machine: &str, installation: &str, project_id: &str, folder: &str) -> Option<Box<Self>> {
        let source = Self {
            machine: machine.into(),
            installation: installation.into(),
            project_id: project_id.into(),
            folder: folder.into(),
        };
        source.valid().then(|| Box::new(source))
    }

    fn valid(&self) -> bool {
        valid_id(&self.machine)
            && valid_id(&self.installation)
            && valid_id(&self.project_id)
            && !self.folder.contains(char::is_control)
            && !self
                .folder
                .split(['/', '\\'])
                .any(|c| matches!(c, "." | ".."))
            && paths::folder_key(&self.folder).is_some_and(|path| !path.ends_with('/'))
    }

    pub fn from_navigation(
        project: &navigation::Project,
        machine: &str,
        installation: &str,
    ) -> Option<Box<Self>> {
        if project.is_bot || project.is_scratch || project.repo_key.is_some() {
            return None;
        }
        Self::new(
            machine,
            installation,
            &project.id,
            location(project, machine)?,
        )
    }

    pub fn on_machine(&self, machine: &str) -> bool {
        self.machine.eq_ignore_ascii_case(machine)
    }

    pub fn server_id(&self) -> &str {
        &self.machine
    }

    pub fn connected(&self, machine: &navigation::Machine, client: &desktop_core::Client) -> bool {
        !client.is_runner()
            && self.machine == machine.id
            && client.machine_scope(machine).as_deref() == Some(&self.installation)
    }

    pub fn original<'a>(
        &self,
        nav: &'a navigation::Navigation,
        machine: &str,
        installation: &str,
    ) -> Option<&'a navigation::Project> {
        if !self.valid() || self.machine != machine || self.installation != installation {
            return None;
        }
        let mut matches = nav
            .projects
            .iter()
            .filter(|project| project.id.eq_ignore_ascii_case(&self.project_id));
        let project = matches.next()?;
        (matches.next().is_none()
            && !project.is_bot
            && !project.is_scratch
            && location(project, machine)? == self.folder)
            .then_some(project)
    }

    pub(crate) fn matches(&self, project: &Project) -> bool {
        project.machine() == Some(&self.machine)
            && self.project_id.eq_ignore_ascii_case(&project.id)
            && self.folder == project.path()
    }

    pub(crate) fn owns(&self, source: &Route) -> bool {
        self.valid()
            && source.live()
            && source.server_id() == Some(&self.machine)
            && source.installation() == Some(&self.installation)
    }
}

fn location<'a>(project: &'a navigation::Project, machine: &str) -> Option<&'a str> {
    let mut locations = project
        .locations
        .iter()
        .filter(|loc| loc.server_id.eq_ignore_ascii_case(machine));
    let first = locations.next()?;
    (locations.next().is_none() && first.server_id == machine).then_some(first.folder_path.as_str())
}

impl MissingCheckout {
    pub fn can_setup(&self) -> bool {
        match &self.source {
            None => !self.repo_key.trim().is_empty(),
            Some(source) => {
                self.repo_key.is_empty() && source.valid() && !source.on_machine(&self.machine_id)
            }
        }
    }

    pub(crate) fn from_peer(routes: &Routes, project: &Project) -> Option<Self> {
        let server = project.machine()?;
        let source = routes
            .peers()
            .into_iter()
            .find(|route| route.server_id() == Some(server) && route.live())?;
        let folder =
            FolderSource::new(server, source.installation()?, &project.id, project.path())?;
        let missing = Self {
            machine_id: routes.current.server_id()?.into(),
            name: project.name.clone(),
            new_worktree: false,
            repo_key: String::new(),
            source: Some(folder),
        };
        (project.can_publish() && missing.can_setup()).then_some(missing)
    }
}
