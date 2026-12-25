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
fn a_verified_folder_can_be_selected_for_setup_without_merging_same_named_folders() {
    let mut catalog = Catalog::default();
    for (machine, git) in [("mac", false), ("linux", true)] {
        let mut peer = Catalog::default();
        peer.adopt(
            &serde_json::from_value(json!({
                "id":"site", "name":"Website", "createdAt":"2026-02-01",
                "locations":[{"id":"location","projectId":"site","serverId":machine,
                    "folderPath":"/src/site","isGitRepository":git}]
            }))
            .unwrap(),
        );
        catalog.include_peer(machine, peer);
    }
    let prefs = ProjectPreferences::default();
    let choices = Choices::new(&catalog, "windows", None, &prefs, "website");
    assert_eq!(choices.matches.len(), 2);
    for machine in ["mac", "linux"] {
        let row = &choices.rows[choices.index(&format!("project|{machine}|SITE")).unwrap()];
        assert!(row.pick("windows", &prefs).is_some());
        assert!(matches!(row.pick(machine, &prefs), Some(Pick::Project(_))));
    }
}

fn checkout(machine: &str, id: &str, name: &str, created: &str) -> Project {
    serde_json::from_value(json!({
        "id": id, "name": name, "createdAt": created, "repoKey": "git/org/site",
        "locations":[{"serverId":machine, "folderPath":format!("/src/{name}"), "isGitRepository":true}]
    })).unwrap()
}

fn remembered_worktree(prefs: &mut ProjectPreferences, machine: &str, id: &str) {
    let mut project = checkout(machine, id, "Site", "2026-01-01");
    project.default_run_location = Some(Location::NewWorktree);
    prefs.remember_default(&project);
}

#[test]
fn a_group_uses_the_oldest_name_but_selects_the_destination_checkout_and_directory() {
    let mut catalog = Catalog::default();
    catalog.adopt(&checkout("mac", "local", "Desktop", "2026-03-01"));
    let mut peer = Catalog::default();
    let mut primary = checkout("linux", "source", "Website", "2026-01-01");
    primary.default_run_location = Some(Location::NewWorktree);
    peer.adopt(&primary);
    catalog.include_peer("linux", peer);

    let prefs = ProjectPreferences::default();
    let choices = Choices::new(&catalog, "mac", None, &prefs, "website desktop");
    assert_eq!(choices.matches.len(), 1);
    let row = &choices.rows[choices.matches.active().unwrap()];
    assert_eq!(row.project().unwrap().name, "Website");
    let Some(Pick::Project(draft)) = row.pick("mac", &prefs) else {
        panic!("Expected the destination checkout");
    };
    assert_eq!(draft.selection().id, "local");
    assert!(draft.selection().new_worktree);
    assert_eq!(draft.project.path(), "/src/Desktop");
    assert!(catalog.project("source").is_none());
    assert!(catalog.at_path("/src/Website").is_none());
    let linked = catalog.linked(&draft.project);
    assert_eq!(linked.len(), 1);
    assert_eq!(linked[0].machine(), Some("linux"));
    assert_eq!(linked[0].id, "source");
}

#[test]
fn a_peer_id_collision_never_marks_or_selects_the_wrong_checkout_or_scratch() {
    let mut catalog = projects();
    let mut first = Catalog::default();
    first.adopt(&checkout("linux", "AAA", "Site", "2026-01-01"));
    catalog.include_peer("linux", first);
    let mut second = Catalog::default();
    second.adopt(&checkout("windows", "alias", "Mirror", "2026-02-01"));
    catalog.include_peer("windows", second);
    let current = Draft::new(catalog.project("AAA").unwrap().clone()).selection();
    let mut prefs = ProjectPreferences::default();
    remembered_worktree(&mut prefs, "windows", "alias");
    let mut choices = Choices::new(&catalog, "mac", Some(&current), &prefs, "site");
    let index = choices.matches.active().unwrap();
    assert!(!choices.rows[index].selected);
    assert!(choices.rows[choices.index("repo|git/org/cafe").unwrap()].selected);
    let Some(Pick::Missing(missing)) = choices.rows[index].pick("mac", &prefs) else {
        panic!("Expected a missing checkout");
    };
    assert_eq!(
        missing,
        MissingCheckout {
            machine_id: "mac".into(),
            name: "Site".into(),
            source: None,
            repo_key: "git/org/site".into(),
            new_worktree: true,
        }
    );
    choices.mark_missing(&missing);
    assert!(choices.rows[index].selected);
    assert_eq!(choices.rows.iter().filter(|row| row.selected).count(), 1);
    assert_eq!(catalog.project("AAA").unwrap().path(), "/src/app");

    catalog.clear_peers();
    let mut refreshed = Choices::new(&catalog, "mac", None, &prefs, "");
    refreshed.mark_missing(&missing);
    assert!(refreshed.index("repo|git/org/site").is_none());
    assert!(!refreshed.rows.iter().any(|row| row.selected));
    assert_eq!(refreshed.command(Command::Accept), Action::Handled);
    assert!(matches!(
        refreshed.rows[refreshed.index(NO_PROJECT).unwrap()].pick("mac", &prefs),
        Some(Pick::NoProject)
    ));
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
    let mut previous = Draft::new(catalog.project("aaa").unwrap().clone()).selection();
    previous.new_worktree = true;
    let current = Draft::new(catalog.project("bbb").unwrap().clone()).selection();
    prefs.remember_selection("mac", Some(&previous), &catalog);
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
    let Some(Pick::Project(draft)) = row.pick("mac", &prefs) else {
        panic!("Expected a checkout on this machine");
    };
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
    menu.toggle("project|mac|BBB", &mut prefs, "");
    assert_eq!(
        keys(&menu),
        ["no-project", "repo|git/org/cafe", "project|mac|BBB"]
    );
    assert_eq!(menu.command(Command::Accept), Action::Pick(2));
    menu.toggle("repo|git/org/cafe", &mut prefs, "");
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
    menu.toggle("project|mac|BBB", &mut prefs, "tools");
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
    assert!(matches!(
        menu.rows[1].pick("mac", &prefs),
        Some(Pick::NoProject)
    ));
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
    remembered_worktree(&mut prefs, "mac", "aaa");
    prefs.remember_selection("mac", Some(&selected), &catalog);
    let primary = catalog.project("AAA").unwrap();
    assert_eq!(prefs.last_selection("mac"), Some(&selected));
    assert!(prefs.prefers_worktree("mac", primary));
    assert!(!prefs.prefers_worktree("linux", primary));
    let mut shared = primary.clone();
    shared.default_run_location = Some(Location::ProjectDirectory);
    assert!(!prefs.prefers_worktree("mac", &shared));
    prefs.remember_selection("mac", None, &catalog);
    assert!(prefs.last_selection("mac").is_none());
    assert!(prefs.prefers_worktree("mac", primary));
}

#[test]
fn an_unremembered_one_time_location_preserves_the_per_machine_preference() {
    let mut catalog = Catalog::default();
    let primary = checkout("mac", "AAA", "App", "2026-01-01");
    catalog.adopt(&primary);
    let mut prefs = ProjectPreferences::default();
    remembered_worktree(&mut prefs, "mac", "AAA");
    let selected = Draft::new(primary.clone()).selection();
    prefs.remember_selection("mac", Some(&selected), &catalog);
    let saved = serde_json::to_vec(&prefs).unwrap();
    let restored: ProjectPreferences = serde_json::from_slice(&saved).unwrap();
    assert!(!selected.new_worktree);
    assert!(restored.last_selection("mac").unwrap().new_worktree);
    assert!(restored.prefers_worktree("mac", &primary));
    assert!(!restored.prefers_worktree("linux", &primary));
}

#[test]
fn the_live_group_default_wins_over_stale_local_memory_on_a_fresh_selection() {
    let mut catalog = Catalog::default();
    let mut local = checkout("mac", "app", "App", "2026-03-01");
    local.default_run_location = Some(Location::NewWorktree);
    catalog.adopt(&local);
    let mut prefs = ProjectPreferences::default();
    remembered_worktree(&mut prefs, "mac", "app");
    let mut selected = Draft::new(local.clone()).selection();
    selected.new_worktree = true;
    prefs.remember_selection("mac", Some(&selected), &catalog);
    assert!(prefs.last_selection("mac").unwrap().new_worktree);

    let mut peer = Catalog::default();
    let mut shared = checkout("linux", "app", "App", "2026-01-01");
    shared.default_run_location = Some(Location::ProjectDirectory);
    peer.adopt(&shared);
    catalog.include_peer("linux", peer);
    prefs.remember_selection("mac", Some(&selected), &catalog);
    assert!(selected.new_worktree);
    assert!(!prefs.last_selection("mac").unwrap().new_worktree);
    assert!(prefs.last_selection("linux").is_none());
    assert!(!prefs.prefers_worktree("linux", &local));
}

#[test]
fn a_confirmed_peer_default_updates_its_next_chat_without_switching_any_other_selection() {
    let mut prefs: ProjectPreferences = serde_json::from_value(json!({
        "last":{
            "mac":{"id":"APP","name":"App","new_worktree":false},
            "linux":{"id":"app","name":"Other","new_worktree":false},
            "windows":{"id":"unrelated","name":"Notes","new_worktree":false}
        },
        "worktrees":{"project|mac|APP":false}
    }))
    .unwrap();
    remembered_worktree(&mut prefs, "mac", "app");
    remembered_worktree(&mut prefs, "windows", "app");
    remembered_worktree(&mut prefs, "empty", "app");
    assert!(prefs.last_selection("mac").unwrap().new_worktree);
    assert!(prefs.saved_worktree("mac", "app", None));
    assert!(!prefs.last_selection("linux").unwrap().new_worktree);
    assert!(!prefs.saved_worktree("linux", "app", None));
    let unrelated = prefs.last_selection("windows").unwrap();
    assert_eq!(unrelated.id, "unrelated");
    assert!(!unrelated.new_worktree);
    assert!(prefs.saved_worktree("windows", "app", None));
    assert!(prefs.last_selection("empty").is_none());
}
