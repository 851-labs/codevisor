use std::collections::HashMap;

use desktop_core::ConnectionId;
use gpui::Global;

use crate::{
    catalog::{Catalog, Recent},
    paths,
    routes::Route,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Retry {
    Projects,
    Folders,
}

#[derive(Default)]
pub(super) struct Cache(HashMap<String, (ConnectionId, Vec<Recent>)>);

impl Global for Cache {}

#[derive(Default)]
pub(super) struct Folders {
    pub items: Vec<Recent>,
    selected_path: Option<String>,
}

impl Cache {
    pub fn record(&mut self, target: &Route, folders: &[Recent]) {
        if target.live()
            && let Some(id) = &target.id
        {
            self.0.insert(
                id.clone(),
                (target.client.connection_id(), folders.to_vec()),
            );
        }
    }

    pub fn folders(&self, target: &Route) -> Option<Vec<Recent>> {
        target.checked().ok()?;
        let (connection, folders) = self.0.get(target.id.as_ref()?)?;
        (*connection == target.client.connection_id()).then(|| folders.clone())
    }
}

impl Folders {
    pub fn retry<'a>(
        &self,
        projects_error: Option<&'a str>,
        folders_error: Option<&'a str>,
    ) -> Option<(Retry, &'a str)> {
        if let Some(message) = projects_error {
            return Some((Retry::Projects, message));
        }
        if self.items.is_empty() {
            return folders_error.map(|message| (Retry::Folders, message));
        }
        None
    }

    pub fn replace(&mut self, mut items: Vec<Recent>, catalog: Option<&Catalog>) {
        catalog
            .unwrap_or(&Catalog::default())
            .suggestions(&mut items);
        self.selected_path = self.selected_path.as_deref().and_then(|selected| {
            items
                .iter()
                .find(|item| paths::same_folder(&item.path, selected))
                .map(|item| item.path.clone())
        });
        self.items = items;
    }

    pub fn filter(&mut self, catalog: &Catalog) {
        let items = std::mem::take(&mut self.items);
        self.replace(items, Some(catalog));
    }

    pub fn select(&mut self, path: Option<&str>) {
        self.selected_path = path.and_then(|path| {
            self.items
                .iter()
                .find(|item| item.path == path)
                .map(|item| item.path.clone())
        });
    }

    pub fn selected(&self) -> Option<&str> {
        self.selected_path.as_deref()
    }

    pub fn navigate(&mut self, key: &str, columns: usize) -> Option<usize> {
        let last = self.items.len().checked_sub(1)?;
        let current = self
            .items
            .iter()
            .position(|item| Some(item.path.as_str()) == self.selected());
        let index = match (key, current) {
            ("home", _) => 0,
            ("end", _) => last,
            ("up" | "down" | "left" | "right", None) => 0,
            ("up", Some(i)) => i.saturating_sub(columns),
            ("down", Some(i)) => (i + columns).min(last),
            ("left", Some(i)) => i.saturating_sub(1),
            ("right", Some(i)) => (i + 1).min(last),
            _ => return None,
        };
        self.selected_path = Some(self.items[index].path.clone());
        Some(index)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn folders(paths: &[&str]) -> Vec<Recent> {
        paths
            .iter()
            .map(|path| Recent {
                path: (*path).into(),
                name: String::new(),
            })
            .collect()
    }

    #[test]
    fn registration_errors_block_cached_tiles_but_refresh_errors_keep_them_available() {
        let mut grid = Folders::default();
        assert_eq!(
            grid.retry(None, Some("No folders")),
            Some((Retry::Folders, "No folders"))
        );
        grid.replace(folders(&["/docs"]), None);
        assert_eq!(grid.retry(None, Some("Offline")), None);
        assert_eq!(
            grid.retry(Some("No projects"), Some("Offline")),
            Some((Retry::Projects, "No projects"))
        );
        assert_eq!(
            grid.retry(Some("No projects"), None),
            Some((Retry::Projects, "No projects"))
        );
        assert_eq!(grid.retry(None, None), None);
    }

    #[test]
    fn cached_tiles_exclude_invalid_paths_while_waiting_for_the_registration_list() {
        let mut grid = Folders::default();
        grid.replace(
            folders(&["relative", "", r"D:\Code\Docs", "d:/code/docs/", "/web"]),
            None,
        );
        assert_eq!(grid.items.len(), 2);
        assert_eq!(grid.items[0].name, "Docs");
        grid.select(Some(r"D:\Code\Docs"));
        let mut catalog = Catalog::default();
        catalog.adopt(
            &serde_json::from_value(json!({
                "id":"p","name":"Docs","createdAt":"2026-04-01",
                "locations":[{"folderPath":"D:/CODE/Docs"}]
            }))
            .unwrap(),
        );
        grid.filter(&catalog);
        assert_eq!(grid.selected(), None);
        assert_eq!(grid.items.len(), 1);
        assert_eq!(grid.items[0].path, "/web");
    }

    #[test]
    fn a_refresh_follows_the_selected_path_and_never_submits_the_replacement_tile() {
        let mut grid = Folders::default();
        grid.replace(folders(&["/one", "/two", r"C:\src\App"]), None);
        grid.select(Some(r"C:\src\App"));
        grid.replace(
            folders(&["c:/SRC/app/", "/unrelated"]),
            Some(&Catalog::default()),
        );
        assert_eq!(grid.selected(), Some("c:/SRC/app/"));
        assert_eq!(grid.items[0].name, "app");
        let mut catalog = Catalog::default();
        catalog.adopt(
            &serde_json::from_value(json!({
                "id":"p", "name":"App", "createdAt":"2026-01-01",
                "locations":[{"folderPath": r"C:\src\App"}]
            }))
            .unwrap(),
        );
        grid.filter(&catalog);
        assert_eq!(grid.items[0].path, "/unrelated");
        assert_eq!(grid.selected(), None);
        grid.select(Some("c:/SRC/app/"));
        assert_eq!(grid.selected(), None);
    }

    #[test]
    fn keyboard_moves_by_tile_and_visible_row_even_after_reflow() {
        let mut grid = Folders::default();
        assert_eq!(grid.navigate("down", 4), None);
        grid.replace(folders(&["/a", "/b", "/c", "/d", "/e", "/f"]), None);
        for (key, columns, path) in [
            ("right", 4, "/a"),
            ("right", 4, "/b"),
            ("down", 4, "/f"),
            ("down", 4, "/f"),
            ("left", 4, "/e"),
            ("up", 4, "/a"),
            ("left", 4, "/a"),
            ("end", 4, "/f"),
            ("up", 3, "/c"),
            ("down", 2, "/e"),
            ("up", 1, "/d"),
            ("down", 4, "/f"),
            ("home", 4, "/a"),
        ] {
            let index = grid.navigate(key, columns).unwrap();
            assert_eq!(grid.selected(), Some(path), "{key} in {columns} columns");
            assert_eq!(grid.items[index].path, path);
        }
        grid.select(None);
        assert_eq!(grid.selected(), None);
    }

    #[test]
    fn recommendations_are_cached_per_machine_and_refiltered_on_reopen() {
        let mut cache = Cache::default();
        let routes = |id: &str| {
            crate::routes::Routes::new(
                desktop_core::Client::new("https://cache.invalid", None).unwrap(),
                Some(id.into()),
            )
        };
        let mut work = routes("work");
        let home = routes("home");
        cache.record(&work.current, &folders(&["/one", "/one/", "/two"]));
        cache.record(&home.current, &folders(&[r"D:\a"]));
        let mut grid = Folders::default();
        grid.replace(
            cache.folders(&work.current).unwrap(),
            Some(&Catalog::default()),
        );
        assert_eq!(
            grid.items
                .iter()
                .map(|item| item.path.as_str())
                .collect::<Vec<_>>(),
            ["/one", "/two"]
        );
        assert!(cache.folders(&routes("unknown").current).is_none());
        assert!(cache.folders(&routes("work").current).is_none());
        work.revoke();
        assert!(cache.folders(&work.current).is_none());
    }
}
