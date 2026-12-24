use super::*;

fn profile() -> SandboxGroup {
    SandboxGroup {
        profile_id: "studio".into(),
        name: "Studio VM".into(),
        provider: "tart".into(),
        owner_device_id: "mac-device".into(),
        owner: Some(connection()),
        host_machine_id: Some("mac".into()),
        account_id: None,
    }
}

fn guest(id: &str, count: usize, sandbox: &SandboxGroup) -> Host {
    Host {
        sandbox: Some(sandbox.clone()),
        ..Host::new(id, count)
    }
}

#[test]
fn verified_guests_share_an_ordered_heading_without_losing_rows_with_matching_ids() {
    let profile = profile();
    let mut mac = Host::new("mac", 1);
    let one = guest("one", 2, &profile);
    let two = guest("two", 2, &profile);
    mac.state.group_order = vec!["sandbox-profile:studio".into(), "machine:mac".into()];
    mac.state.collapsed.insert("machine:one".into());
    let list = Listing::fleet(
        &[mac.source(), two.source(), one.source()],
        &mac.state,
        Some(1),
        Vec::new(),
    );
    assert_eq!(list.groups.len(), 3);
    assert_eq!(list.groups[0].title, "Machines");
    let group = &list.groups[1];
    assert_eq!(group.id, Id::SandboxProfile("studio".into()));
    assert_eq!(group.id.key(), "sandbox-profile:studio");
    assert_eq!(group.id.order_key(), "sandbox-profile:studio");
    assert_eq!(group.title, "Studio VM");
    assert_eq!(group.sandbox, Some(&profile));
    assert!(!group.closed);
    assert!(!group.more);
    assert!(!list.names_machine(group));
    assert_eq!(
        group
            .roots
            .iter()
            .copied()
            .map(tree::key)
            .collect::<Vec<_>>(),
        [("one", "0"), ("two", "0"), ("one", "1"), ("two", "1")]
    );
    assert_eq!(list.groups[2].id, Id::Machine("mac".into()));
    assert!(list.groups[2].sandbox.is_none());
    assert!(list.names_machine(&list.groups[2]));
}

#[test]
fn a_draft_alone_gets_its_profile_heading_and_reuses_the_previously_imported_order_slot() {
    let profile = profile();
    let mut mac = Host::new("mac", 0);
    let one = guest("one", 0, &profile);
    mac.state.group_order = vec![
        "machine:sandbox-profile:studio".into(),
        "machine:mac".into(),
    ];
    let list = mac.with_pending(&one, vec![pending("mac", 2), pending("one", 1)]);
    let group = &list.groups[1];
    assert_eq!(group.id, Id::SandboxProfile("studio".into()));
    assert_eq!(group.sandbox, Some(&profile));
    assert!(group.roots.is_empty());
    assert!(list.names_machine(group));
    assert_eq!(titles(&list, group), ["Draft 1"]);

    let moved = [list.groups[2].id.clone(), group.id.clone()];
    crate::desk::sidebar::order::reorder(&mut mac.state.group_order, &moved);
    assert_eq!(
        mac.state.group_order,
        ["machine:mac", "sandbox-profile:studio"]
    );
}

#[test]
fn conflicting_claims_reject_the_entire_profile_even_when_one_guest_only_has_a_draft() {
    let shared = profile();
    let one = guest("one", 1, &shared);
    let three = guest("three", 1, &shared);
    for conflict in [
        SandboxGroup {
            owner: Some(connection()),
            ..shared.clone()
        },
        SandboxGroup {
            owner_device_id: "another-device".into(),
            ..shared.clone()
        },
        SandboxGroup {
            account_id: Some("another-account".into()),
            ..shared.clone()
        },
    ] {
        let two = guest("two", 0, &conflict);
        let list = Listing::fleet(
            &[one.source(), two.source(), three.source()],
            &one.state,
            Some(PAGE),
            vec![pending("two", 2)],
        );
        assert_eq!(
            list.groups.iter().map(|g| g.id.key()).collect::<Vec<_>>(),
            ["Workspaces", "machine:two", "machine:one", "machine:three"]
        );
        assert!(list.groups.iter().all(|group| group.sandbox.is_none()));
        assert_eq!(titles(&list, &list.groups[1]), ["Draft 2"]);
    }
}

#[test]
fn cloud_drafts_use_the_verified_destination_and_keep_machine_details_when_collapsed() {
    let cloud = SandboxGroup {
        profile_id: "cloud".into(),
        name: "Build workers".into(),
        provider: "daytona".into(),
        owner_device_id: "codevisor-cloud".into(),
        owner: None,
        host_machine_id: None,
        account_id: Some("team".into()),
    };
    let mut one = guest("one", 2, &cloud);
    let two = guest("two", 0, &cloud);
    let alone = one.list(&two);
    assert!(alone.names_machine(&alone.groups[1]));

    let mut draft = pending("two", 2);
    draft.selected = true;
    let open = one.with_pending(&two, vec![draft.clone()]);
    assert_eq!(open.groups.len(), 2);
    assert_eq!(open.groups[1].sandbox, Some(&cloud));
    assert!(!open.names_machine(&open.groups[1]));
    assert_eq!(
        titles(&open, &open.groups[1]),
        ["Draft 2", "Workspace 0", "Workspace 1"]
    );

    one.state.collapsed.insert("sandbox-profile:cloud".into());
    let closed = one.with_pending(&two, vec![draft]);
    let group = &closed.groups[1];
    assert!(group.closed);
    assert!(!closed.names_machine(group));
    assert_eq!(titles(&closed, group), ["Draft 2"]);
}

#[test]
fn profile_collapse_keeps_the_selected_guest_or_its_replacement_despite_matching_workspace_ids() {
    let profile = profile();
    let mut two = guest("two", 1, &profile);
    let one = guest("one", 1, &profile);
    two.state.selected = Some("0".into());
    two.state.collapsed.insert("sandbox-profile:studio".into());
    let list = two.list(&one);
    let sections = list.sections();
    assert_eq!(sections.len(), 1);
    assert_eq!(
        sections[0]
            .iter()
            .copied()
            .map(tree::key)
            .collect::<Vec<_>>(),
        [("two", "0")]
    );
    assert_eq!(list.destinations().len(), 2);

    let mut draft = pending("one", 1);
    draft.workspace = Some("0".into());
    draft.selected = true;
    let replaced = two.with_pending(&one, vec![draft]);
    assert_eq!(titles(&replaced, &replaced.groups[1]), ["Draft 1"]);
    assert!(replaced.sections().is_empty());
}

#[test]
fn pin_section_and_archive_members_do_not_contribute_to_the_profile_or_its_machine_count() {
    let profile = profile();
    let mut one = guest("one", 1, &profile);
    let mut two = guest("two", 4, &profile);
    one.sections = fixture(0).2;
    two.state.pinned.insert("2".into());
    one.state.collapsed.remove("Archived");
    two.nav.workspaces[3].is_archived = true;
    two.nav.workspaces[3].archived_at = Some("2026-01-01".into());
    two.nav.workspaces[0].is_archived = true;
    two.nav.workspaces[0].archived_at = Some("2026-01-02".into());
    let list = Listing::fleet(
        &[one.source(), two.source()],
        &one.state,
        Some(1),
        Vec::new(),
    );
    assert_eq!(
        list.groups.iter().map(|g| g.id.clone()).collect::<Vec<_>>(),
        [
            Id::Pinned,
            Id::Custom(SECTION),
            Id::List,
            Id::SandboxProfile("studio".into()),
            Id::Archive
        ]
    );
    assert_eq!(ids(&list.groups[0]), ["2"]);
    assert_eq!(ids(&list.groups[1]), ["1"]);
    assert_eq!(ids(&list.groups[3]), ["0"]);
    assert_eq!(list.groups[3].roots[0].server_id, "one");
    assert!(list.names_machine(&list.groups[3]));
    let archive = &list.groups[4];
    assert!(archive.more);
    assert_eq!(archive.roots.len(), 1);
    assert_eq!(tree::key(archive.roots[0]), ("two", "0"));
    assert!(!list.names_machine(archive));
}

#[test]
fn machine_names_are_not_profile_evidence_and_other_groupings_ignore_verified_profiles() {
    let profile = profile();
    let mut one = guest("one", 1, &profile);
    let mut two = Host::new("two", 1);
    two.machine.name = profile.name.clone();
    let list = one.list(&two);
    assert_eq!(list.groups[1].id, Id::SandboxProfile("studio".into()));
    assert_eq!(list.groups[2].id, Id::Machine("two".into()));

    two.sandbox = Some(SandboxGroup {
        profile_id: "different".into(),
        ..profile.clone()
    });
    let same_name = one.list(&two);
    assert_eq!(same_name.groups[1].id, Id::SandboxProfile("studio".into()));
    assert_eq!(
        same_name.groups[2].id,
        Id::SandboxProfile("different".into())
    );

    two.sandbox = Some(profile);
    one.state.grouping = Grouping::Project;
    let list = one.list(&two);
    assert_eq!(list.groups[1].id, Id::Project("project|one|p".into()));
    assert_eq!(list.groups[2].id, Id::Project("project|two|p".into()));
    assert!(list.groups.iter().all(|group| group.sandbox.is_none()));

    one.state.grouping = Grouping::Flat;
    one.state.grouping_explicit = true;
    let list = one.list(&two);
    assert_eq!(list.groups.len(), 1);
    assert_eq!(list.groups[0].id, Id::List);
    assert_eq!(list.groups[0].roots.len(), 2);
    assert!(list.groups[0].sandbox.is_none());
}
