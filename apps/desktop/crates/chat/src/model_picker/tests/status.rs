use super::*;

#[test]
fn announcements_distinguish_matching_models_from_the_fixed_footer() {
    let mut results = Results::new(catalog().model_menu(None), &Saved::default());
    assert_eq!(results.announcement(), "5 results");
    results.search("Beta");
    assert_eq!(results.announcement(), "Beta, Studio, Café, 1 of 2");
    results.tab(false);
    assert_eq!(
        results.announcement(),
        "Add to Favorites, Beta, Studio, Café, 1 of 2"
    );
    results.navigate(Move::Down);
    assert_eq!(results.announcement(), "Manage Harnesses…, 2 of 2");
    results.search("unmatched");
    assert_eq!(results.announcement(), "0 results");
}

#[test]
fn selected_favorites_keep_their_state_in_the_keyboard_announcement() {
    let catalog = catalog();
    let selected = catalog.find(&("agent".into(), "family/a".into())).unwrap();
    let saved: Saved = serde_json::from_value(json!({
        "composer.favoriteModels": [{"harnessID":"agent", "modelValue":"family/a"}]
    }))
    .unwrap();
    let mut results = Results::new(catalog.model_menu(Some(&selected)), &saved);
    results.navigate(Move::Down);
    assert_eq!(
        results.announcement(),
        "Alpha, Studio, Café, 1 of 6, selected, favorite"
    );
    results.tab(false);
    assert!(
        results
            .announcement()
            .starts_with("Remove from Favorites, Alpha, ")
    );
    results.tab(true);
    assert!(!results.announcement().starts_with("Remove from Favorites"));
}
