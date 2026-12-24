use super::Editor;
use crate::{
    editor::Route,
    projects::{self, Choice, Project},
};
use desktop_ui::run;
use gpui::{Context, Task};

pub(in crate::editor) struct Peer {
    pub route: Route,
    pub projects: Option<Vec<Project>>,
    pub loading: Option<Task<()>>,
}

impl Peer {
    pub(super) fn load(route: Route, cx: &mut Context<Editor>) -> Self {
        let id = route.id().to_owned();
        let source = route.clone();
        let loading = run(
            cx,
            async move { Project::list(&source).await },
            move |editor, result, _| {
                if let Some(peer) = editor.peers.iter_mut().find(|p| p.route.id() == id) {
                    peer.loading = None;
                    peer.projects = result.ok();
                }
            },
        );
        Self {
            route,
            projects: None,
            loading: Some(loading),
        }
    }
}

impl Editor {
    pub(in crate::editor) fn load_peer_projects(&mut self, cx: &mut Context<Self>) {
        self.peers = self
            .connected_peers()
            .into_iter()
            .map(|route| Peer::load(route, cx))
            .collect();
    }

    pub(super) fn available_projects(&self) -> Vec<Choice> {
        let (Some(bot), Some(local)) = (self.target.edited(), &self.projects) else {
            return Vec::new();
        };
        let peers = self
            .peers
            .iter()
            .filter(|peer| peer.route.check().is_ok())
            .filter_map(|peer| Some((peer.route.id(), peer.projects.as_deref()?)));
        projects::choices(bot, local, peers)
    }

    pub(super) fn source(&self, id: &str) -> Option<&Route> {
        self.peers
            .iter()
            .find(|p| p.route.id() == id)
            .map(|p| &p.route)
    }
}

pub(super) fn record(projects: &mut Option<Vec<Project>>, project: &Project) {
    let projects = projects.get_or_insert_default();
    if let Some(old) = projects
        .iter_mut()
        .find(|p| p.id.eq_ignore_ascii_case(&project.id))
    {
        old.clone_from(project);
    } else {
        projects.push(project.clone());
    }
}
