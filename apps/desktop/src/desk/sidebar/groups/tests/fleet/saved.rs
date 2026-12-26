use super::*;
use crate::profile::{Preferences, sidebar::workspaces::Offer};

fn listing<'a>(host: &'a Host, offer: &'a Offer, prefs: &Preferences) -> Listing<'a> {
    Listing::with_saved(
        &[host.source()],
        &host.state,
        Some(PAGE),
        Vec::new(),
        std::slice::from_ref(offer),
        prefs,
    )
}

#[test]
fn saved_sidebar_shows_disconnected_machine_without_automatic_destinations() {
    let mut home = Host::new("mac", 1);
    let mut prefs = Preferences::default();
    let offer = Offer::fixture(&["a", "b"], &mut prefs, None);
    let list = listing(&home, &offer, &prefs);
    assert_eq!(list.groups[0].title, "Machines");
    let group = &list.groups[2];
    assert_eq!(group.id, Id::Machine("server".into()));
    assert_eq!(group.title, "Remote Linux");
    assert_eq!(titles(&list, group), ["Sailboat", "Sailboat"]);
    assert!(group.roots.is_empty());
    assert_eq!(list.destinations().len(), 1);
    assert_eq!(list.sections().len(), 1);
    assert!(list.visible_rows(group).all(|row| !row.selected));
    let key = group.id.key();
    home.state.collapsed.insert(key);
    let list = listing(&home, &offer, &prefs);
    assert!(titles(&list, &list.groups[2]).is_empty());
}

#[test]
fn saved_sidebar_obeys_explicit_flat_grouping_and_yields_to_live_ownership() {
    let mut home = Host::new("mac", 1);
    home.state.grouping_explicit = true;
    let mut prefs = Preferences::default();
    let offer = Offer::fixture(&["a"], &mut prefs, None);
    let list = listing(&home, &offer, &prefs);
    assert_eq!(list.groups.len(), 1);
    assert_eq!(titles(&list, &list.groups[0]), ["Workspace 0", "Sailboat"]);
    let peer = Host::new("server", 1);
    let live = Listing::with_saved(
        &[home.source(), peer.source()],
        &home.state,
        Some(PAGE),
        Vec::new(),
        std::slice::from_ref(&offer),
        &prefs,
    );
    assert_eq!(
        titles(&live, &live.groups[0]),
        ["Workspace 0", "Workspace 0"]
    );
}

#[test]
fn saved_sidebar_uses_only_owner_pins_and_unambiguous_custom_memberships() {
    let mut home = Host::new("mac", 2);
    home.sections = fixture(0).2;
    let mut prefs = Preferences::default();
    let offer = Offer::fixture(&["1", "2", "3"], &mut prefs, None);
    offer.pin(&mut prefs, "3");
    let list = listing(&home, &offer, &prefs);
    assert_eq!(list.groups[0].id, Id::Pinned);
    assert_eq!(titles(&list, &list.groups[0]), ["Sailboat"]);
    assert_eq!(list.groups[1].id, Id::Custom(SECTION));
    assert_eq!(titles(&list, &list.groups[1]), ["Sailboat"]);
    assert_eq!(
        titles(&list, &list.groups[3]),
        ["Workspace 0", "Workspace 1"]
    );
    assert_eq!(titles(&list, &list.groups[4]), ["Sailboat"]);
}

#[test]
fn saved_sidebar_combines_only_verified_copies_of_the_same_repository() {
    let mut home = Host::new("mac", 1);
    home.state.grouping = Grouping::Project;
    home.nav.projects[0].repo_key = Some("git.example/app".into());
    home.nav.projects[0].name = "App".into();
    let mut prefs = Preferences::default();
    let offer = Offer::fixture(&["a"], &mut prefs, Some("git.example/app"));
    let list = listing(&home, &offer, &prefs);
    assert_eq!(list.groups.len(), 2);
    assert_eq!(list.groups[1].title, "App");
    assert_eq!(titles(&list, &list.groups[1]), ["Workspace 0", "Sailboat"]);
    let isolated = listing(&home, &offer, &Preferences::default());
    assert_eq!(isolated.groups.len(), 3);
    assert_eq!(
        isolated.groups[2].id,
        Id::Project("project|server|p".into())
    );
    assert_eq!(isolated.groups[2].title, "Harbor");
}

#[test]
fn saved_sidebar_does_not_transfer_pins_between_identical_workspace_ids() {
    let mut home = Host::new("mac", 1);
    home.state.pinned.insert("0".into());
    let mut prefs = Preferences::default();
    let offer = Offer::fixture(&["0"], &mut prefs, None);
    let list = listing(&home, &offer, &prefs);
    assert_eq!(list.groups[0].id, Id::Pinned);
    assert_eq!(titles(&list, &list.groups[0]), ["Workspace 0"]);
    assert_eq!(titles(&list, &list.groups[2]), ["Sailboat"]);
    home.state.pinned.clear();
    offer.pin(&mut prefs, "0");
    let list = listing(&home, &offer, &prefs);
    assert_eq!(titles(&list, &list.groups[0]), ["Sailboat"]);
    assert_eq!(titles(&list, &list.groups[2]), ["Workspace 0"]);
}

#[test]
fn saved_sidebar_respects_collapsed_list_and_keeps_the_palette_separate() {
    let mut home = Host::new("mac", 1);
    home.state.collapsed.insert(Id::List.key());
    let mut prefs = Preferences::default();
    let offer = Offer::fixture(&["remote"], &mut prefs, None);
    let list = listing(&home, &offer, &prefs);
    assert_eq!(list.groups.len(), 1);
    assert!(titles(&list, &list.groups[0]).is_empty());
    let palette = Listing::with_saved(
        &[home.source()],
        &home.state,
        None,
        vec![],
        std::slice::from_ref(&offer),
        &prefs,
    );
    assert!(palette.groups.iter().all(|g| g.saved.is_empty()));
    let entries = palette.destinations();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].server_id, "mac");
}
