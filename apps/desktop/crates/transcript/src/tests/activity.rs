use super::{Disclosure, History, Kind, Turn, project, turn};
use serde_json::json;
use std::sync::Arc;

fn status(turn: &mut Turn, n: u64, status: &str) {
    turn.live(
        n,
        &json!({"sessionUpdate":"tool_call","statePosition":1,
        "kind":"image_generation","toolCallId":"art","status":status,"title":"Harness label"}),
    )
    .unwrap();
}

fn labels(turn: Turn) -> Vec<String> {
    let mut history = History::default();
    history.turns.push(Arc::new(turn));
    project(&history, &Disclosure::default())
        .iter()
        .filter_map(|row| row.text().map(str::to_owned))
        .collect()
}

#[test]
fn image_activity_explains_progress_and_terminal_states_outside_work() {
    for (state, active, expected) in [
        ("in_progress", true, "Generating image…"),
        ("in_progress", false, "Image generation stopped"),
        ("cancelled", false, "Image generation cancelled"),
        ("failed", true, "Image generation failed"),
        ("completed", false, "Generated image unavailable"),
    ] {
        let mut image = turn();
        status(&mut image, 2, state);
        image.item.is_generating = active;
        assert_eq!(labels(image), [expected], "{state} active={active}");
    }
}

#[test]
fn file_result_replaces_only_its_own_status_once() {
    let mut image = turn();
    status(&mut image, 1, "in_progress");
    image
        .live(
            2,
            &json!({"sessionUpdate":"tool_call","statePosition":2,"toolCallId":"second",
        "kind":"image_generation","status":"failed","title":"Second"}),
        )
        .unwrap();
    let done = json!({"sessionUpdate":"tool_call","toolCallId":"art","kind":"image_generation",
        "statePosition":1,"status":"completed","rawOutput":{"attachment":{"fileId":"pic","name":"art.png","mimeType":"image/png","sizeBytes":14}}});
    image.live(3, &done).unwrap();
    image.live(4, &done).unwrap();
    image.item.is_generating = false;
    let mut history = History::default();
    history.turns.push(Arc::new(image));
    let rows = project(&history, &Disclosure::default());
    assert_eq!(
        rows.iter()
            .filter(|row| matches!(row.kind, Kind::File(..)))
            .count(),
        1
    );
    assert_eq!(
        rows.iter().filter_map(|row| row.text()).collect::<Vec<_>>(),
        ["Image generation failed", "art.png"]
    );
}

#[test]
fn nested_image_progress_is_kept_in_the_parent_disclosure() {
    let mut image = turn();
    image
        .live(
            1,
            &json!({"sessionUpdate":"tool_call","toolCallId":"nested","parentToolCallId":"other",
        "kind":"image_generation","status":"in_progress","title":"Generating"}),
        )
        .unwrap();
    assert!(labels(image).is_empty());
}
