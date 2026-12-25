use super::{Category, rank, tokens, uptime};
#[test]
fn active_categories_are_sorted_by_usage_and_deferred_keep_their_order() {
    let data: Vec<Category> = serde_json::from_str(
        r#"[
        {"name":"Early","tokens":5,"isDeferred":true},
        {"name":"Input","tokens":42},
        {"name":"Free space","tokens":450},
        {"name":"Late","tokens":400,"isDeferred":true},
        {"name":"Autocompact buffer","tokens":370},
        {"name":"Cached input","tokens":70}
    ]"#,
    )
    .unwrap();
    assert_eq!(
        super::categories(&data)
            .iter()
            .map(|c| c.name.as_str())
            .collect::<Vec<_>>(),
        [
            "Cached input",
            "Input",
            "Autocompact buffer",
            "Free space",
            "Early",
            "Late"
        ]
    );
}
#[test]
fn compact_counts_preserve_units() {
    assert_eq!(tokens(995.), "995");
    assert_eq!(tokens(15320.), "15.3k");
    assert_eq!(tokens(2_000_000.), "2M");
    assert_eq!(uptime(90060), "1d 1h");
}
#[test]
fn free_space_and_deferred_tools_follow_actual_usage() {
    let categories:[Category;4]=serde_json::from_str(r#"[{"name":"Messages","tokens":42},{"name":"Autocompact buffer","tokens":2},{"name":"Free space","tokens":10},{"name":"Tools","tokens":5,"isDeferred":true}]"#).unwrap();
    assert_eq!(categories.each_ref().map(rank), [0, 1, 2, 3]);
}
