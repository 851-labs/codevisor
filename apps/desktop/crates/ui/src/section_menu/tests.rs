use super::*;
use SectionEntry::{Choice, Create, Divider};

fn section(number: u128, name: &str) -> Section {
    Section {
        id: Uuid::from_u128(number),
        name: name.to_owned(),
        position: number.to_string(),
    }
}

#[test]
fn an_empty_picker_checks_no_section_and_separates_create_once() {
    assert_eq!(
        section_entries(&[], None),
        [
            Choice {
                label: "No Section",
                target: None,
                checked: true,
            },
            Divider,
            Create,
        ]
    );
}

#[test]
fn duplicate_labels_keep_their_order_and_only_the_current_id_is_checked() {
    let sections = [section(1, "Notes"), section(2, "Notes")];
    let current = Some(sections[1].id);
    assert_eq!(
        section_entries(&sections, current),
        [
            Choice {
                label: "No Section",
                target: None,
                checked: false,
            },
            Divider,
            Choice {
                label: "Notes",
                target: Some(sections[0].id),
                checked: false,
            },
            Choice {
                label: "Notes",
                target: current,
                checked: true,
            },
            Divider,
            Create,
        ]
    );
}

#[test]
fn moves_follow_the_live_neighbors_and_stop_at_each_edge() {
    let mut sections = vec![section(1, "A"), section(2, "B"), section(3, "C")];
    let id = sections[1].id;
    let targets = |items: &[Section]| {
        [SectionMove::Up, SectionMove::Down].map(|direction| direction.target(items, id))
    };
    assert_eq!(targets(&sections), [Some(0), Some(2)]);
    sections.swap(0, 1);
    assert_eq!(targets(&sections), [None, Some(1)]);
    sections.swap(0, 2);
    assert_eq!(targets(&sections), [Some(1), None]);
    assert_eq!(targets(&sections[2..]), [None, None]);
    assert_eq!(targets(&sections[..2]), [None, None]);
}

#[test]
fn the_first_section_adds_one_group_and_leaves_unassigned_bots_checked() {
    let unassigned = Choice {
        label: "No Section",
        target: None,
        checked: true,
    };
    assert_eq!(section_entries(&[], None), [unassigned, Divider, Create]);

    let sections = [section(1, "No Section")];
    let custom = Some(sections[0].id);
    for current in [None, custom] {
        assert_eq!(
            section_entries(&sections, current),
            [
                Choice {
                    label: "No Section",
                    target: None,
                    checked: current.is_none(),
                },
                Divider,
                Choice {
                    label: "No Section",
                    target: custom,
                    checked: current.is_some(),
                },
                Divider,
                Create,
            ]
        );
    }
}
