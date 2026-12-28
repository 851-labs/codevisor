use super::*;
use crate::desk::sidebar::roster::Local;

fn local(host: &Host, multiple: bool) -> Source<'_> {
    Source {
        local: Some(Local { multiple }),
        ..host.source()
    }
}

fn listing(host: &Host, multiple: bool) -> Listing<'_> {
    Listing::fleet(&[local(host, multiple)], &host.state, Some(PAGE), vec![])
}

#[test]
fn roster_changes_the_default_without_adding_sources_or_saving_a_choice() {
    let mut home = Host::new("studio", 2);
    home.machine.platform = "darwin".into();
    home.nav.workspaces[1].server_id = "other".into();

    let grouped = listing(&home, true);
    assert_eq!(grouped.groups.len(), 2);
    assert_eq!(grouped.groups[0].title, "Machines");
    assert_eq!(grouped.groups[1].id, Id::Machine("studio".into()));
    assert_eq!(grouped.groups[1].title, "This Mac");
    assert_eq!(titles(&grouped, &grouped.groups[1]), ["Workspace 0"]);
    let destinations = grouped.destinations();
    assert_eq!(destinations.len(), 1);
    assert_eq!(tree::key(destinations[0]), ("studio", "0"));

    let flat = listing(&home, false);
    assert_eq!(flat.groups.len(), 1);
    assert_eq!(flat.groups[0].title, "Workspaces");
    assert_eq!(titles(&flat, &flat.groups[0]), ["Workspace 0"]);
}

#[test]
fn saved_grouping_wins_as_the_roster_changes_and_project_collapse_stays_local() {
    let mut home = Host::new("linux", 1);
    home.state.grouping_explicit = true;
    home.state.collapsed.insert("project:p".into());
    for multiple in [false, true] {
        home.state.grouping = Grouping::Flat;
        let flat = listing(&home, multiple);
        assert_eq!(flat.groups.len(), 1);
        assert_eq!(flat.groups[0].title, "Workspaces");

        home.state.grouping = Grouping::Project;
        let projects = listing(&home, multiple);
        assert_eq!(projects.groups[0].title, "Projects");
        assert!(projects.groups[1].closed);

        home.state.grouping = Grouping::Machine;
        let machines = listing(&home, multiple);
        assert_eq!(machines.groups[0].title, "Machines");
        assert_eq!(machines.groups[1].title, "linux machine");
    }
}

#[test]
fn collapsing_the_list_keeps_the_machine_choice_and_exposes_only_the_selected_row() {
    let mut home = Host::new("studio", 2);
    home.state.selected = Some("1".into());
    for closed in [Id::Machine("studio".into()), Id::List] {
        home.state.collapsed = [closed.key()].into();
        let sources = [local(&home, true)];
        assert_eq!(
            home.state.effective_grouping(&sources, &[]),
            Grouping::Machine
        );
        let list = Listing::fleet(&sources, &home.state, Some(PAGE), vec![]);
        assert_eq!(list.groups[0].title, "Machines");
        let group = list.groups.last().unwrap();
        assert_eq!(group.id, closed);
        assert!(group.closed);
        assert_eq!(list.names_machine(group), closed != Id::List);
        assert_eq!(titles(&list, group), ["Workspace 1"]);
        assert_eq!(list.visible_rows(group).next().unwrap().depth, 0);
        assert_eq!(list.destinations().len(), 2);
    }
}

#[test]
fn only_the_local_mac_gets_the_local_title_even_from_a_remote_sidebar() {
    let mut home = Host::new("local", 1);
    let mut remote = Host::new("remote", 1);
    home.machine.platform = "darwin".into();
    remote.machine.platform = "darwin".into();
    remote.machine.name = "Studio".into();
    let list = Listing::fleet(
        &[remote.source(), local(&home, false)],
        &home.state,
        Some(PAGE),
        vec![],
    );
    let title = |id: &str| {
        let machine = Id::Machine(id.into());
        list.groups
            .iter()
            .find(|group| group.id == machine)
            .unwrap()
            .title
            .as_str()
    };
    assert_eq!(title("remote"), "Studio");
    assert_eq!(title("local"), "This Mac");
}

#[test]
fn when_all_workspaces_are_pinned_the_main_heading_still_identifies_the_grouping() {
    let mut home = Host::new("studio", 1);
    home.state.pinned.insert("0".into());
    let list = listing(&home, true);
    assert_eq!(
        list.groups.iter().map(|g| g.id.clone()).collect::<Vec<_>>(),
        [Id::Pinned, Id::List]
    );
    assert_eq!(list.groups[1].title, "Machines");
    assert_eq!(list.destinations().len(), 1);
}

#[test]
fn archives_alone_hide_active_sections_even_after_a_collapse() {
    let mut home = Host::new("studio", 1);
    home.nav.workspaces[0].is_archived = true;
    home.sections = fixture(0).2;
    home.state.collapsed.insert(Id::List.key());
    let list = listing(&home, true);
    assert_eq!(
        list.groups.iter().map(|g| g.id.clone()).collect::<Vec<_>>(),
        [Id::Archive]
    );
    assert_eq!(ids(&list.groups[0]), ["0"]);
}
