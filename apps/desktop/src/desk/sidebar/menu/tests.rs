use super::*;

#[test]
fn rename_stays_with_pin_before_the_optional_section_group() {
    let entries = |sections| {
        Placement {
            pinned: false,
            can_pin: true,
            sections,
        }
        .entries(false, Some("main"))
        .collect::<Vec<_>>()
    };
    assert!(matches!(
        entries(Some(Sections::default())).as_slice(),
        [
            PlacementEntry::Pin { .. },
            PlacementEntry::Rename("main"),
            PlacementEntry::Divider,
            PlacementEntry::MoveToSection(_)
        ]
    ));
    assert!(matches!(
        entries(None).as_slice(),
        [PlacementEntry::Pin { .. }, PlacementEntry::Rename(_)]
    ));
}

#[test]
fn a_standalone_move_submenu_does_not_start_with_a_divider() {
    let entries = Placement {
        pinned: false,
        can_pin: false,
        sections: Some(Sections::default()),
    }
    .entries(true, None::<()>)
    .collect::<Vec<_>>();
    assert!(matches!(
        entries.as_slice(),
        [PlacementEntry::MoveToSection(_)]
    ));
}
