use super::super::super::{
    Placement,
    rows::{Availability, Mark},
    tests::{session, target},
};
use super::*;
use desktop_core::sections::Section;
use gpui::WeakEntity;
use serde_json::Value;

fn commands(row: &Row, entries: Vec<Entry>, extended: bool) -> Content {
    let menu = Menu(WeakEntity::new_invalid());
    let mut choices = Content::default();
    choices.row(&menu, row, entries, extended);
    choices
}

fn workspace(extended: bool) -> Content {
    workspace_with_section(extended, Uuid::from_u128(7))
}

fn workspace_with_section(extended: bool, id: Uuid) -> Content {
    let row = target(false, false);
    let mut sections = Sections::default();
    sections.items.push(Section {
        id,
        name: "Plan ⌘W".into(),
        position: "a".into(),
    });
    let workspace = Workspace::Active {
        mark: Mark::for_session(row.at.connection, "host", &session(false), false),
        new_tab: Availability::Shortcut(Command::NewTab),
        placement: Placement {
            pin: Some(false),
            sections: Some(sections),
        },
        rename: Some(row.clone()),
        archive: Some(Availability::Shortcut(Command::Archive)),
    };
    commands(&row, workspace.entries(), extended)
}

#[test]
fn active_workspace_matches_swift_order_and_three_dividers() {
    let content = workspace(false);
    let roots = content.rows.iter().filter(|i| i.parent == 0);
    let frames: Vec<_> = roots
        .map(|item| (item.title.as_str(), item.divider, item.shortcut))
        .collect();
    assert_eq!(
        frames,
        [
            ("Mark as Unread", false, ""),
            ("Pin", true, ""),
            ("Rename", false, ""),
            ("Move to Section", true, ""),
            ("Archive", true, "⇧⌘A"),
        ]
    );
    assert!(content.selected(5).is_none());
    assert!(content.selected(2).is_some());
    assert_eq!(content.rows.last().unwrap().symbol, "archivebox");
}

#[test]
fn alternate_menu_keeps_new_tab_for_the_original_workspace() {
    let plain = workspace(false);
    let extended = workspace(true);
    assert!(!extended.matches(&plain));
    assert_eq!(extended.rows[1].title, "New Tab");
    assert_eq!(extended.rows[1].shortcut, "⌘T");
    let only = commands(
        &target(false, false),
        vec![Entry::Item(Item::NewTab(Availability::Enabled))],
        false,
    );
    assert_eq!(only.rows.len(), 1);
    assert_eq!(only.rows[0].title, "New Tab");
}

#[test]
fn move_destinations_have_stable_parents_and_user_titles_stay_literal() {
    let content = workspace(false);
    let bytes = content.encode().unwrap();
    let lines: Vec<Value> = serde_json::from_slice(&bytes).unwrap();
    assert!(
        lines
            .iter()
            .all(|line| line.as_object().unwrap().len() == 7)
    );
    assert_eq!(lines[4]["parent"], 4);
    assert_eq!(lines[4]["checked"], true);
    assert_eq!(lines[5]["title"], "Plan ⌘W");
    assert_eq!(lines[5]["shortcut"], "");
    assert_eq!(lines[5]["divider"], true);
    assert_eq!(lines[6]["title"], "New Section…");
    assert!(content.selected(7).is_some());
}

#[test]
fn replaced_sections_with_identical_labels_invalidate_the_menu() {
    let original = workspace(false);
    let replaced = workspace_with_section(false, Uuid::from_u128(8));
    assert!(original.matches(&workspace(false)));
    assert_eq!(original.encode(), replaced.encode());
    assert!(!original.matches(&replaced));
}

#[test]
fn native_tab_uses_swift_actions_with_rename_and_keep_in_the_extended_menu() {
    let row = target(false, true);
    let saved = || {
        Tab {
            mark: Mark::for_session(row.at.connection, "host", &session(false), false),
            rename: Some(row.clone()),
            preview: false,
            close: Some(Availability::Enabled),
        }
        .entries()
        .into_iter()
        .map(Entry::Item)
        .collect()
    };
    let normal = commands(&row, saved(), false);
    assert_eq!(normal.rows.len(), 2);
    assert_eq!(normal.rows[0].title, "Mark as Unread");
    assert_eq!(normal.rows[1].title, "Close Tab");
    assert!(normal.rows[1].divider);
    let extended = commands(&row, saved(), true);
    assert_eq!(extended.rows[1].title, "Rename Chat…");
    let preview = || {
        vec![
            Entry::Item(Item::Keep),
            Entry::Item(Item::Divider),
            Entry::Item(Item::Close(Availability::Enabled)),
        ]
    };
    let regular = commands(&row, preview(), false);
    assert_eq!(regular.rows.len(), 1);
    assert_eq!(regular.rows[0].title, "Close Tab");
    assert!(!regular.rows[0].divider);
    assert_eq!(commands(&row, preview(), true).rows[0].title, "Keep Tab");
    assert_eq!(
        commands(&row, vec![Entry::Item(Item::Keep)], false).rows[0].title,
        "Keep Tab"
    );
}

#[test]
fn native_close_shortcut_is_bound_to_the_clicked_background_tab() {
    let entry = Entry::Item(Item::Close(Availability::Enabled));
    let content = commands(&target(false, true), vec![entry], false);
    assert_eq!(content.rows[0].shortcut, "⌘W");
    assert!(matches!(
        content.selected(2),
        Some(PopupMenuItem::ElementItem {
            handler: Some(_),
            ..
        })
    ));
}

#[test]
fn disabled_actions_and_invalid_tags_have_no_target() {
    let entry = Entry::Item(Item::Close(Availability::Disabled));
    let content = commands(&target(false, true), vec![entry], false);
    assert_eq!(content.rows[0].shortcut, "");
    for tag in [0, 1, 2, 3, u64::MAX] {
        assert!(content.selected(tag).is_none());
    }
}

#[test]
fn native_contract_rejects_oversized_menus() {
    let mut content = Content::default();
    assert!(content.encode().is_none());
    for _ in 0..256 {
        content.push(0, "", PopupMenuItem::new("item"));
    }
    assert!(content.encode().is_some());
    content.push(0, "", PopupMenuItem::new("overflow"));
    assert!(content.encode().is_none());
    let mut giant = Content::default();
    giant.push(0, "", PopupMenuItem::new("x".repeat(262144)));
    assert!(giant.encode().is_none());
}
