use super::plan::{Catalog, Missing, Plan};
use anyhow::Result;
use serde_json::{Value, json};

fn entry(key: &str, digest: &str, time: u64) -> Value {
    let mut v = json!({
        "key": key, "value":{"name":key, "hash":digest.repeat(64)},
        "timestamp":{"wallMs":time, "counter":0, "deviceId":"source"}
    });
    if digest.is_empty() {
        v["value"] = Value::Null;
        v["deleted"] = json!(true);
    }
    v
}

fn catalog(entries: &[Value], installed: &[&str]) -> Result<Catalog> {
    let skills = installed
        .iter()
        .map(|s| json!({"name":s,"directoryName":s}))
        .collect::<Vec<_>>();
    Catalog::new(
        serde_json::from_value(json!({"namespace":"codevisor-skills","entries":entries}))?,
        serde_json::from_value(json!({"skills":skills}))?,
    )
}

fn request(key: &str, digest: &str) -> Missing {
    Missing {
        directory_name: key.into(),
        hash: digest.repeat(64),
    }
}

#[test]
fn a_shared_record_is_not_a_shared_skill_until_both_machines_have_the_files() -> Result<()> {
    let records = [entry("map", "a", 7)];
    let source = catalog(&records, &["map"])?;
    let empty = catalog(&records, &[])?;
    let plan = Plan::new([source.clone(), empty.clone()])?;
    assert!(plan.delta(0).is_empty() && plan.delta(1).is_empty());
    assert!(!plan.settled(&[source.clone(), empty]));
    let transfers = plan.transfers(1, &[request("map", "a")])?;
    assert_eq!(transfers.into_iter().collect::<Vec<_>>(), ["a".repeat(64)]);
    assert!(plan.settled(&[source.clone(), source]));
    Ok(())
}

#[test]
fn missing_requests_cannot_specify_an_unrelated_hash_or_an_unpublished_donor() -> Result<()> {
    let source = catalog(&[entry("map", "a", 7)], &["map"])?;
    let other = catalog(&[entry("gone", "", 9), entry("table", "b", 1)], &["table"])?;
    let plan = Plan::new([source, other])?;
    for req in [
        request("map", "b"),
        request("table", "b"),
        request("gone", "a"),
        request("other", "a"),
    ] {
        assert!(plan.transfers(1, &[req]).is_err());
    }
    let missing = catalog(&[entry("map", "a", 7)], &[])?;
    let absent = Plan::new([missing.clone(), missing])?;
    assert!(absent.transfers(0, &[request("map", "a")]).is_err());
    Ok(())
}

#[test]
fn changes_in_both_directions_keep_original_clocks_and_do_not_resurrect_removals() -> Result<()> {
    let mac_entries = [
        entry("map", "1", 10),
        entry("test", "a", 1),
        entry("gone", "", 8),
    ];
    let pc_entries = [
        entry("map", "2", 2),
        entry("test", "b", 5),
        entry("gone", "1", 7),
    ];
    let plan = Plan::new([
        catalog(&mac_entries, &["map", "test"])?,
        catalog(&pc_entries, &["map", "test", "gone"])?,
    ])?;
    assert_eq!(serde_json::to_value(plan.delta(0))?, json!([pc_entries[1]]));
    assert_eq!(
        serde_json::to_value(plan.delta(1))?,
        json!([mac_entries[2], mac_entries[0]])
    );
    assert!(plan.transfers(0, &[request("test", "a")]).is_err());
    let after = catalog(
        &[
            mac_entries[0].clone(),
            pc_entries[1].clone(),
            mac_entries[2].clone(),
        ],
        &["map", "test"],
    )?;
    assert!(plan.settled(&[after.clone(), after]));
    Ok(())
}

#[test]
fn rejects_duplicate_keys_unsafe_directories_invalid_digests_and_inconsistent_tombstones() {
    let e = entry("check", "a", 1);
    assert!(catalog(&[e.clone(), e.clone()], &[]).is_err());
    assert!(catalog(&[], &["check", "check"]).is_err());
    for key in [
        "",
        ".",
        "..",
        ".private",
        "../secret",
        "drag\\map",
        "drive:key",
        "\u{202e}safe",
        "with\nline",
    ] {
        assert!(catalog(&[entry(key, "a", 1)], &[]).is_err());
    }
    for digest in ["ab", "G", " ", "A"] {
        assert!(catalog(&[entry("safe", digest, 1)], &[]).is_err());
    }
    let mut removed = e;
    removed["deleted"] = json!(true);
    assert!(catalog(&[removed], &[]).is_err());
    let at_limit = entry("check", "a", (1 << 53) - 1);
    assert!(catalog(&[at_limit], &[]).is_err());
}

#[test]
fn same_clock_conflicts_and_cross_platform_aliases_are_never_auto_resolved() -> Result<()> {
    let one = catalog(&[entry("map", "a", 1)], &["map"])?;
    let two = catalog(&[entry("map", "b", 1)], &["map"])?;
    let alias = catalog(&[entry("Map", "b", 4)], &["Map"])?;
    assert!(Plan::new([one.clone(), two]).is_err());
    assert!(Plan::new([alias, one]).is_err());
    Ok(())
}

#[test]
fn when_wall_times_match_counter_then_device_decide_the_latest_revision() -> Result<()> {
    let old = entry("map", "a", 1);
    let mut new = entry("map", "b", 1);
    new["timestamp"]["deviceId"] = json!("worker");
    for id in ["worker", "other"] {
        new["timestamp"]["deviceId"] = json!(id);
        new["timestamp"]["counter"] = json!(if id == "other" { 1 } else { 0 });
        let plan = Plan::new([
            catalog(std::slice::from_ref(&new), &["map"])?,
            catalog(std::slice::from_ref(&old), &["map"])?,
        ])?;
        assert_eq!(serde_json::to_value(plan.delta(1))?, json!([new]));
    }
    Ok(())
}

#[test]
fn review_lists_exactly_the_visible_effects_even_with_prior_missing_files() -> Result<()> {
    use super::plan::Change;
    use std::collections::BTreeMap;
    let one = catalog(
        &[
            entry("edit", "a", 2),
            entry("gone", "", 3),
            entry("add", "b", 1),
            entry("lost", "c", 1),
        ],
        &["edit", "add", "lost"],
    )?;
    let two = catalog(
        &[
            entry("edit", "d", 1),
            entry("gone", "b", 1),
            entry("lost", "c", 1),
        ],
        &["edit", "gone"],
    )?;
    let plan = Plan::new([one, two])?;
    assert!(plan.changes(0).is_empty());
    assert_eq!(
        plan.changes(1),
        BTreeMap::from([
            ("edit", Change::Update),
            ("gone", Change::Remove),
            ("add", Change::Install),
            ("lost", Change::Repair)
        ])
    );
    assert!(plan.shareable());
    Ok(())
}

#[test]
fn locally_unpublished_folders_require_a_fresh_review_and_missing_winners_cannot_spread()
-> Result<()> {
    use super::plan::Change;
    let empty = catalog(&[], &[])?;
    let plan = Plan::new([catalog(&[], &["draft"])?, empty.clone()])?;
    assert!(plan.needs_publication());
    assert_eq!(plan.changes(0)["draft"], Change::Publish);
    let orphan = catalog(&[entry("draft", "a", 1)], &[])?;
    let missing = Plan::new([orphan.clone(), empty])?;
    assert!(!missing.shareable());
    assert!(Plan::new([orphan.clone(), orphan])?.shareable());
    Ok(())
}

#[test]
fn unknown_payload_fields_and_wrong_namespaces_cannot_be_forwarded() -> Result<()> {
    let mut raw = entry("map", "a", 9);
    raw["value"]["private"] = json!("unexpected");
    assert!(catalog(&[raw], &[]).is_err());
    let doc = serde_json::from_value(json!({"namespace":"settings","entries":[]}))?;
    assert!(Catalog::new(doc, serde_json::from_value(json!({"skills":[]}))?).is_err());
    Ok(())
}
