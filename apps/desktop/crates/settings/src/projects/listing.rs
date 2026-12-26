use super::*;
use desktop_ui::project_defaults::{Catalog, OfflineCheckout, Status};
use gpui_kit_assets::IconName;
use std::collections::HashSet;

pub(super) enum Entry<'a> {
    Live(&'a Group),
    Offline(Offline<'a>),
}

pub(super) struct Offline<'a> {
    pub id: &'a str,
    pub copies: &'a [OfflineCheckout],
}

impl<'a> Entry<'a> {
    pub fn list(groups: &'a [Group], catalog: Option<&'a Catalog>) -> Vec<Self> {
        let mut entries: Vec<_> = groups.iter().map(Self::Live).collect();
        let Some(catalog) = catalog.filter(|c| !c.is_empty()) else {
            return entries;
        };
        let displayed: HashSet<_> = groups.iter().map(|g| g.id.as_str()).collect();
        let online: HashSet<_> = groups
            .iter()
            .flat_map(|g| &g.members)
            .map(|m| m.machine.id().to_ascii_lowercase())
            .collect();
        for (id, status) in catalog {
            if !displayed.contains(id.as_str())
                && let Some(project) = Offline::new(id, status)
                && !project
                    .copies
                    .iter()
                    .any(|p| online.contains(&p.server.to_ascii_lowercase()))
            {
                entries.push(Self::Offline(project));
            }
        }
        if entries.len() > groups.len() {
            entries.sort_by_cached_key(|entry| (model::name_order(entry.title()), entry.id()));
        }
        entries
    }

    fn id(&self) -> &'a str {
        match self {
            Self::Live(g) => &g.id,
            Self::Offline(p) => p.id,
        }
    }

    pub fn title(&self) -> &'a str {
        match self {
            Self::Live(g) => &g.primary().project.name,
            Self::Offline(p) => p.title(),
        }
    }

    pub fn matches(&self, ui: &Ui) -> bool {
        match self {
            Self::Live(g) => g.matches_search(&ui.query, g.sync_status(ui.cx)),
            Self::Offline(p) => p.matches(&ui.query),
        }
    }

    pub fn row(&self, ui: &Ui) -> Div {
        let summary = match self {
            Self::Live(g) => {
                let primary = g.primary();
                primary
                    .project
                    .repo_key
                    .as_deref()
                    .map(public_repo)
                    .unwrap_or_else(|| primary.location.folder_path.clone())
            }
            Self::Offline(p) => {
                let subtitle = p.repository().unwrap_or_else(|| p.copies[0].path.clone());
                format!("Offline · {subtitle}")
            }
        };
        let id = self.id().to_owned();
        row()
            .gap(px(10.))
            .child(icon(IconName::Folder, 17.).text_color(ui.cx.theme().muted_foreground))
            .child(
                ui.link(
                    id.clone(),
                    self.title().to_owned(),
                    summary,
                    Action::go(Page::Project(id)),
                )
                .flex_1()
                .min_w_0(),
            )
    }
}

impl<'a> Offline<'a> {
    fn new(id: &'a str, status: &'a Status) -> Option<Self> {
        let copies = status.offline.as_ref();
        (!copies.is_empty()).then_some(Self { id, copies })
    }

    pub fn resolve(route: &str, catalog: Option<&'a Catalog>) -> Option<Self> {
        let catalog = catalog?;
        if route.starts_with("repo|") {
            let (id, status) = catalog.get_key_value(route)?;
            return Self::new(id, status);
        }
        let (machine, project) = route.strip_prefix("project|")?.split_once('|')?;
        let mut matches = catalog.iter().filter(|(_, status)| {
            status
                .offline
                .iter()
                .any(|p| p.server == machine && p.project.eq_ignore_ascii_case(project))
        });
        let (id, status) = matches.next()?;
        if matches.next().is_some() {
            return None;
        }
        Self::new(id, status)
    }

    pub fn title(&self) -> &'a str {
        &self.copies[0].title
    }

    pub fn repository(&self) -> Option<String> {
        self.id.strip_prefix("repo|").map(public_repo)
    }

    pub fn matches(&self, query: &str) -> bool {
        let matches = |text: &str| text.to_lowercase().contains(query);
        query.is_empty()
            || self
                .copies
                .iter()
                .any(|p| matches(&p.title) || matches(&p.name) || matches(&p.path))
            || self.repository().is_some_and(|repo| matches(&repo))
    }
}
