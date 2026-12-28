use super::*;
use desktop_ui::project_defaults::{Catalog, OfflineCheckout, Status};
use desktop_ui::system_icon;
use gpui::{FontWeight, Pixels, SharedString, Stateful};
use gpui_component::{IconName, Theme};
use gpui_kit_assets::IconName as Glyph;
use std::collections::HashSet;

const SEARCH_THRESHOLD: usize = 6;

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
        entries.extend(Self::offline_entries(groups, catalog));
        if entries.len() > groups.len() {
            entries.sort_by_cached_key(|entry| (model::name_order(entry.title()), entry.id()));
        }
        entries
    }

    pub fn show_search(groups: &'a [Group], catalog: Option<&'a Catalog>, query: &str) -> bool {
        if !query.is_empty() || groups.len() > SEARCH_THRESHOLD {
            return true;
        }
        catalog.filter(|c| !c.is_empty()).is_some_and(|catalog| {
            Self::offline_entries(groups, catalog)
                .nth(SEARCH_THRESHOLD - groups.len())
                .is_some()
        })
    }

    fn offline_entries(groups: &'a [Group], catalog: &'a Catalog) -> impl Iterator<Item = Self> {
        let displayed: HashSet<_> = groups.iter().map(|g| g.id.as_str()).collect();
        let online: HashSet<_> = groups
            .iter()
            .flat_map(|g| &g.members)
            .map(|m| m.machine.id().to_ascii_lowercase())
            .collect();
        catalog.iter().filter_map(move |(id, status)| {
            if displayed.contains(id.as_str()) {
                return None;
            }
            let project = Offline::new(id, status)?;
            let already_online = project
                .copies
                .iter()
                .any(|p| online.contains(&p.server.to_ascii_lowercase()));
            (!already_online).then_some(Self::Offline(project))
        })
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

    pub fn row(&self, ui: &Ui) -> Stateful<Div> {
        let action = Action::go(self.destination());
        let title = SharedString::from(self.title().to_owned());
        let summary = SharedString::from(self.summary());
        let theme = ui.cx.theme();
        ui.link_row(
            project_row(),
            self.id().to_owned(),
            &title,
            &summary,
            action,
        )
        .child(folder(theme))
        .child(labels().child(name(title)).child(callout(summary, theme)))
        .child(chevron(theme))
    }

    fn destination(&self) -> Page {
        Page::Project(self.id().to_owned())
    }

    fn summary(&self) -> String {
        match self {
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
        }
    }
}

fn project_row() -> Div {
    row().h(px(54.)).gap(px(11.)).min_w_0()
}

fn folder(theme: &Theme) -> Div {
    symbol(px(18.)).pl(px(2.)).child(
        system_icon("folder.fill", Glyph::Folder, 18)
            .points(14)
            .natural_size()
            .color(theme.muted_foreground),
    )
}

fn chevron(theme: &Theme) -> Div {
    symbol(px(10.)).child(
        system_icon("chevron.right", IconName::ChevronRight, 12)
            .points(10)
            .natural_size()
            .weight(FontWeight::SEMIBOLD)
            .color(theme.muted_foreground.opacity(0.43)),
    )
}

fn symbol(width: Pixels) -> Div {
    row().w(width).flex_none().justify_center()
}

fn labels() -> Div {
    column().flex_1().min_w_0().gap(px(3.))
}

fn name(text: SharedString) -> Div {
    div()
        .truncate()
        .font_weight(FontWeight::NORMAL)
        .text_size(px(13.))
        .line_height(px(16.))
        .child(text)
}

fn callout(text: SharedString, theme: &Theme) -> Div {
    div()
        .truncate()
        .font_weight(FontWeight::NORMAL)
        .text_color(theme.muted_foreground)
        .text_size(px(12.))
        .line_height(px(15.))
        .child(text)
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::grouped::tests::fixed;
    use crate::projects::tests::{active, offline, project};

    #[test]
    fn folder_and_chevron_frame_the_two_line_project_label() {
        let theme = Theme::default();
        let mut row = project_row();
        let mut folder = folder(&theme);
        let mut chevron = chevron(&theme);
        let icon = fixed(folder.style().size.width);
        let gap = fixed(row.style().gap.width);
        assert_eq!(fixed(row.style().size.height), px(54.));
        assert_eq!(px(215.) + icon / 2., px(224.));
        assert_eq!(px(215.) + icon + gap, px(244.));
        assert_eq!(px(870.) - fixed(chevron.style().size.width) / 2., px(865.));

        let mut title = name("Project".into());
        let mut detail = callout("example.test/project".into(), &theme);
        let title = &title.style().text;
        let detail = &detail.style().text;
        let spacing = fixed(labels().style().gap.height);
        assert_eq!(title.font_weight, Some(FontWeight::NORMAL));
        assert_eq!(fixed(title.font_size), px(13.));
        assert_eq!(fixed(detail.font_size), px(12.));
        assert_eq!(detail.color, Some(theme.muted_foreground));
        assert_eq!(spacing, px(3.));
        let subtitle_top = px(82.) + fixed(title.line_height) + spacing;
        assert_eq!(subtitle_top, px(101.));
        assert_eq!(subtitle_top + fixed(detail.line_height), px(116.));
    }

    #[test]
    fn search_counts_only_listed_copies_and_stays_available_for_an_active_query() {
        let routes = ProjectRoutes::default();
        let machine = Machine::fixture(&routes, "local");
        let rows = (1..=7)
            .map(|i| project("local", &i.to_string(), None))
            .collect();
        let groups = Group::by_repository(active(&machine, rows));
        let catalog = Catalog::from([
            (
                "project|local|1".into(),
                offline("peer", "dup", "Duplicate"),
            ),
            ("project|local|X".into(), offline("LOCAL", "x", "Stale")),
            ("project|peer|Y".into(), offline("peer", "y", "Notes")),
        ]);

        assert!(!Entry::show_search(&groups[..6], None, ""));
        assert!(Entry::show_search(&groups, None, ""));
        assert!(!Entry::show_search(&groups[..5], Some(&catalog), ""));
        assert!(Entry::show_search(&groups[..6], Some(&catalog), ""));
        assert!(Entry::show_search(&[], None, "notes"));
    }

    #[test]
    fn identical_titles_keep_distinct_live_and_offline_activation_targets() {
        let routes = ProjectRoutes::default();
        let machine = Machine::fixture(&routes, "local");
        let groups = Group::by_repository(active(&machine, vec![project("local", "1", None)]));
        let repo = "repo|https://user:pass@host/org/repo?token=private";
        let catalog = Catalog::from([(repo.into(), offline("peer", "copy", "Project 1"))]);
        let entries = Entry::list(&groups, Some(&catalog));
        let links = entries
            .iter()
            .map(|entry| (entry.title(), entry.summary(), entry.destination()))
            .collect::<Vec<_>>();
        assert_eq!(
            links,
            [
                (
                    "Project 1",
                    "/src/1".into(),
                    Page::Project("project|local|1".into())
                ),
                (
                    "Project 1",
                    "Offline · https://host/org/repo".into(),
                    Page::Project(repo.into())
                ),
            ]
        );
    }
}
