use super::*;
use crate::menu::Move;
use serde_json::json;

fn projects() -> Catalog {
    let mut catalog = Catalog::default();
    for project in [
        json!({"id":"AAA","name":"Café","createdAt":"2026-01-01","repoKey":"git/org/cafe",
               "locations":[{"folderPath":"/src/app","isGitRepository":true}]}),
        json!({"id":"bbb","name":"Tools","createdAt":"2026-02-01",
               "locations":[{"folderPath":r"C:\src\Tools","isGitRepository":false}]}),
        json!({"id":"ccc","name":"Mirror","createdAt":"2026-03-01","repoKey":"git/org/cafe",
               "defaultRunLocation":"newWorktree","locations":[{"folderPath":"/alt/cafe","isGitRepository":true}]}),
    ] {
        catalog.adopt(&serde_json::from_value(project).unwrap());
    }
    catalog
}

fn keys(choices: &Choices) -> Vec<&str> {
    choices.rows.iter().map(|row| row.key.as_str()).collect()
}

#[test]
fn only_a_visible_boundary_between_favorites_and_regular_results_has_a_divider() {
    let catalog = projects();
    let mut prefs = ProjectPreferences::default();
    prefs.toggle("no-project");
    prefs.toggle("project|mac|BBB");
    let mut menu = Choices::new(&catalog, "mac", None, &prefs, "");
    assert!(!menu.divider_before(0));
    assert!(!menu.divider_before(1));
    assert!(menu.divider_before(2));
    assert!(!menu.divider_before(3));
    menu.filter("src");
    assert!(menu.divider_before(1));
    assert_eq!(menu.command(Command::Accept), Action::Pick(1));
    menu.command(Command::Move(Move::Down));
    assert_eq!(menu.command(Command::Accept), Action::Pick(2));
    for query in ["cafe", "c:/src/tools", r"C:\src\tools"] {
        menu.filter(query);
        assert_eq!(menu.matches.len(), 1, "{query}");
        assert!(!menu.divider_before(0));
        assert!(!menu.divider_before(1));
    }
}

#[test]
fn the_project_menu_uses_the_open_draft_even_when_last_selection_points_elsewhere() {
    use crate::{PickerTarget, picker::Entry};
    let mut prefs = ProjectPreferences::default();
    let catalog = projects();
    let previous = Draft::new(catalog.project("aaa").unwrap().clone()).selection();
    let current = Draft::new(catalog.project("bbb").unwrap().clone()).selection();
    prefs.remember("mac", Some(&previous), true);
    assert_eq!(Entry::Combined.current("mac", &prefs), Some(&previous));
    let menu = Entry::Menu(PickerTarget::Projects(Some(current.clone())));
    assert_eq!(menu.current("mac", &prefs), Some(&current));
    let empty = Entry::Menu(PickerTarget::Projects(None));
    assert_eq!(empty.current("mac", &prefs), None);
    let choices = Choices::new(&catalog, "mac", empty.current("mac", &prefs), &prefs, "");
    assert!(choices.rows[0].selected);
    assert!(choices.rows[1..].iter().all(|row| !row.selected));
}

#[test]
fn a_repository_uses_workspace_order_but_shows_its_oldest_member_and_shared_location() {
    let catalog = projects();
    let prefs = ProjectPreferences::default();
    let selected = Selection {
        id: "CCC".into(),
        name: "old name".into(),
        new_worktree: false,
    };
    let choices = Choices::new(&catalog, "mac", Some(&selected), &prefs, "/alt cafe");
    assert_eq!(
        keys(&choices),
        ["no-project", "repo|git/org/cafe", "project|mac|BBB"]
    );
    assert_eq!(choices.matches.active(), Some(1));
    let row = &choices.rows[1];
    assert!(row.selected);
    assert!(!choices.rows[0].selected);
    let draft = row.draft(&catalog, "mac", &prefs).unwrap();
    assert_eq!(
        draft.selection(),
        Selection {
            id: "AAA".into(),
            name: "Café".into(),
            new_worktree: true
        }
    );
    assert_eq!(draft.project.path(), "/src/app");
    assert!(draft.changes().is_none());
}

#[test]
fn favorite_order_keeps_missing_entries_and_unstarring_restores_recency() {
    let catalog = projects();
    let mut prefs: ProjectPreferences = serde_json::from_value(json!({
        "composer.favoriteProjects":["project|mac|BBB","absent","no-project","project|mac|BBB"]
    }))
    .unwrap();
    let mut menu = Choices::new(&catalog, "mac", None, &prefs, "");
    assert_eq!(
        keys(&menu),
        ["project|mac|BBB", "no-project", "repo|git/org/cafe"]
    );
    assert!(menu.rows[1].selected && menu.rows[1].favorite);
    menu.toggle("project|mac|BBB", &mut prefs, &catalog, "");
    assert_eq!(
        keys(&menu),
        ["no-project", "repo|git/org/cafe", "project|mac|BBB"]
    );
    assert_eq!(menu.command(Command::Accept), Action::Pick(2));
    menu.toggle("repo|git/org/cafe", &mut prefs, &catalog, "");
    assert_eq!(
        serde_json::to_value(&prefs).unwrap()["composer.favoriteProjects"],
        json!(["absent", "no-project", "repo|git/org/cafe"])
    );
    let elsewhere = Choices::new(&catalog, "linux", None, &prefs, "");
    assert!(elsewhere.rows[1].favorite);
    assert_eq!(elsewhere.rows[2].key, "project|linux|BBB");
}

#[test]
fn secondary_keyboard_actions_never_choose_a_project_or_lose_the_target_after_promotion() {
    let catalog = projects();
    let mut prefs = ProjectPreferences::default();
    let mut menu = Choices::new(&catalog, "mac", None, &prefs, "");
    assert_eq!(menu.command(Command::Accept), Action::Handled);
    assert_eq!(menu.command(Command::Favorite), Action::Pass);
    assert_eq!(menu.command(Command::Space), Action::Pass);
    menu.filter("tools");
    assert_eq!(menu.command(Command::Tab), Action::Handled);
    assert_eq!(menu.command(Command::Space), Action::Favorite(2));
    menu.toggle("project|mac|BBB", &mut prefs, &catalog, "tools");
    assert_eq!(menu.command(Command::Accept), Action::Favorite(0));
    assert_eq!(menu.command(Command::BackTab), Action::Handled);
    assert_eq!(menu.command(Command::Accept), Action::Pick(0));
    menu.filter("no project");
    assert_eq!(menu.command(Command::Favorite), Action::Favorite(1));
    menu.command(Command::Tab);
    menu.command(Command::Move(Move::Down));
    assert_eq!(menu.command(Command::Favorite), Action::Pass);
    assert_eq!(menu.command(Command::Accept), Action::Footer);
    menu.command(Command::Move(Move::Up));
    assert_eq!(menu.command(Command::Accept), Action::Pick(1));
    assert!(menu.rows[1].draft(&catalog, "mac", &prefs).is_none());
}

#[test]
fn memory_is_per_machine_and_no_project_never_inherits_the_previous_worktree() {
    let catalog = projects();
    let mut prefs = ProjectPreferences::default();
    let selected = Selection {
        id: "aaa".into(),
        name: "Café".into(),
        new_worktree: true,
    };
    prefs.remember("mac", Some(&selected), true);
    let primary = catalog.project("AAA").unwrap();
    assert_eq!(prefs.last_selection("mac"), Some(&selected));
    assert!(prefs.prefers_worktree("mac", primary));
    assert!(!prefs.prefers_worktree("linux", primary));
    let mut shared = primary.clone();
    shared.default_run_location = Some(Location::ProjectDirectory);
    assert!(!prefs.prefers_worktree("mac", &shared));
    prefs.remember("mac", None, false);
    assert!(prefs.last_selection("mac").is_none());
    assert!(prefs.prefers_worktree("mac", primary));
}

#[test]
fn an_unremembered_one_time_location_preserves_the_per_machine_preference() {
    let catalog = projects();
    let primary = catalog.project("AAA").unwrap();
    let mut prefs = ProjectPreferences::default();
    let mut selected = Draft::new(primary.clone()).selection();
    selected.new_worktree = true;
    prefs.remember("mac", Some(&selected), true);
    selected.new_worktree = false;
    prefs.remember("mac", Some(&selected), false);
    let saved = serde_json::to_vec(&prefs).unwrap();
    let restored: ProjectPreferences = serde_json::from_slice(&saved).unwrap();
    assert_eq!(restored.last_selection("mac"), Some(&selected));
    assert!(restored.prefers_worktree("mac", primary));
    assert!(!restored.prefers_worktree("linux", primary));
}
