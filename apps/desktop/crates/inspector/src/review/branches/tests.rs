use super::Choice;
use crate::git::{Branch, Refs};
use serde_json::json;

#[test]
fn branch_picker_reaches_every_branch_even_after_an_exact_match() {
    let mut refs = Refs::default();
    for i in 0..512 {
        refs.branches.push(Branch {
            name: format!("feature-{i}"),
            remote: false,
        });
    }
    refs.branches.push(Branch {
        name: "feature".into(),
        remote: false,
    });
    refs.current_branch = Some("feature".into());
    let choices = Choice::rows(&refs, Some("feature-11"));
    assert_eq!(choices.len(), 513);
    assert_eq!(choices[512].target, "feature");
    assert!(choices[512].current);
    assert!(!choices[512].selected);
    assert!(choices[11].selected);
}

#[test]
fn branch_picker_distinguishes_same_named_local_and_remote_refs() {
    let refs: Refs = serde_json::from_value(json!({
        "currentBranch":"origin/test",
        "branches":[
            {"name":"origin/test","remote":false},
            {"name":"origin/test","remote":true},
            {"name":"origin/main","remote":true}
        ],
    }))
    .unwrap();
    let choices = Choice::rows(&refs, Some("refs/remotes/origin/test"));
    assert_eq!(choices[0].target, "refs/heads/origin/test");
    assert!(choices[0].current && !choices[0].selected);
    assert_eq!(choices[1].target, "refs/remotes/origin/test");
    assert!(choices[1].selected && !choices[1].current);
    assert_eq!(choices[2].target, "origin/main");
}

#[test]
fn branch_picker_keeps_qualified_selections_and_skips_deleted_branches() {
    let refs: Refs = serde_json::from_value(json!({
        "branches":[{"name":"main"},{"name":"release"}]
    }))
    .unwrap();
    let rows = Choice::rows(&refs, Some("refs/heads/main"));
    assert_eq!(rows[0].target, "refs/heads/main");
    assert!(rows[0].selected && !rows[0].current);
    let rows = Choice::rows(&refs, Some("gone"));
    assert_eq!(rows.len(), 2);
    assert!(rows.iter().all(|row| !row.selected));
}
