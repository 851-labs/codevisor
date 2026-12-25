use super::{Choice, Entry, Model, Picker, Selection};
use std::sync::Arc;

fn entry(name: &str, folder: bool) -> Entry {
    Entry {
        path: format!("/repo/{name}"),
        name: crate::paths::name(name).into(),
        is_directory: folder,
        is_symbolic_link: false,
    }
}

#[test]
fn arrows_skip_headers_and_return_uses_the_requested_destination() {
    let mut model = Model::new("/repo".into());
    model.list(
        "/repo".into(),
        super::Listing {
            path: Some("/repo".into()),
            entries: vec![entry("src", true), entry("main.rs", false)],
            skipped_directories: 0,
            truncated: false,
        },
    );
    let mut picker = Picker {
        recent: vec![
            Arc::new(entry("gone.md", false)),
            Arc::new(entry("src/notes.md", false)),
        ],
        ..Picker::default()
    };
    picker.rebuild(&model);
    assert!(matches!(picker.choices[0], Choice::Header(_)));
    assert_eq!(
        picker.selection(false),
        Some(Selection::Current("/repo/src/notes.md".into()))
    );
    assert_eq!(picker.step(true), Some(3));
    assert_eq!(
        picker.selection(false),
        Some(Selection::Search("/repo/src".into()))
    );
    assert_eq!(picker.step(true), Some(4));
    assert_eq!(picker.step(true), None);
    assert_eq!(
        picker.selection(true),
        Some(Selection::NewTab("/repo/main.rs".into()))
    );
    assert_eq!(picker.step(false), Some(3));
    assert_eq!(picker.step(false), Some(1));
    model.search(Some(vec![entry("matched.rs", false)]));
    picker.rebuild(&model);
    assert_eq!(picker.cursor, Some(0));
    assert_eq!(picker.choices.len(), 1);
    model.search(Some(Vec::new()));
    picker.rebuild(&model);
    assert_eq!(picker.selection(false), None);
}

#[test]
fn a_removed_recent_under_an_unlisted_folder_stays_hidden_until_seen_again() {
    let mut model = Model::new("/repo".into());
    let mut picker = Picker {
        recent: vec![
            Arc::new(entry("src/old.md", false)),
            Arc::new(entry("src2/other.md", false)),
        ],
        ..Picker::default()
    };
    picker.retire(&model.invalidate(["/repo/src"]));
    picker.rebuild(&model);
    assert_eq!(
        picker.selection(false),
        Some(Selection::Current("/repo/src2/other.md".into()))
    );
    model.search(Some(vec![entry("src/old.md", false)]));
    picker.rebuild(&model);
    model.search(None);
    picker.rebuild(&model);
    assert_eq!(
        picker.selection(false),
        Some(Selection::Current("/repo/src/old.md".into()))
    );
}

#[test]
fn an_old_click_cannot_open_the_new_result_at_the_same_position() {
    let mut model = Model::new("/repo".into());
    let mut picker = Picker::default();
    model.search(Some(vec![entry("before", false)]));
    picker.rebuild(&model);
    let before = model.rows[0].entry.clone();
    model.search(Some(vec![entry("after", false)]));
    picker.rebuild(&model);
    assert!(!picker.choose(&before));
    assert!(picker.choose(&model.rows[0].entry));
    assert_eq!(
        picker.selection(false),
        Some(Selection::Current("/repo/after".into()))
    );
}

#[test]
fn a_recent_file_and_its_directory_entry_have_distinct_stable_accessibility_ids() {
    let mut model = Model::new("/repo".into());
    model.list(
        "/repo".into(),
        super::Listing {
            path: Some("/repo".into()),
            entries: vec![entry("notes.md", false)],
            skipped_directories: 0,
            truncated: false,
        },
    );
    let recent = Arc::new(entry("notes.md", false));
    let mut picker = Picker {
        recent: vec![recent.clone(), Arc::new(entry("notes.md", false))],
        ..Picker::default()
    };
    let ids = |picker: &Picker| {
        picker
            .choices
            .iter()
            .filter_map(|choice| match choice {
                Choice::Header(_) => None,
                Choice::Entry(file, section) => Some(section.row_id(file)),
            })
            .collect::<Vec<_>>()
    };
    picker.rebuild(&model);
    let before = ids(&picker);
    assert_eq!(before.len(), 2);
    assert_ne!(before[0], before[1]);
    assert!(picker.choose(&recent));
    assert_eq!(picker.cursor, Some(1));
    assert!(picker.choose(&model.rows[0].entry));
    assert_eq!(picker.cursor, Some(3));
    assert_eq!(
        picker.selection(false),
        Some(Selection::Current("/repo/notes.md".into()))
    );
    picker.rebuild(&model);
    assert_eq!(ids(&picker), before);
    picker.recent.clear();
    picker.rebuild(&model);
    assert_eq!(ids(&picker), before[1..]);
}
