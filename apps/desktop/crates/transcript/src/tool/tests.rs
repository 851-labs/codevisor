use super::{Part, Tool};
use serde_json::{Value, json};

fn command(shell: &str, status: &str, exit: i64, visible: &str, body: &str) -> Value {
    let raw = json!({
        "chunk_id":"exec-1-1","command":shell,"terminal_status":status,
        "description":"internal description","exit_code":exit,"output":body,"truncated":false
    });
    json!({
        "kind":"execute","rawInput":{"command":shell},"exitCode":exit,"status":status,
        "rawOutput":raw.to_string(),
        "content":[{"type":"content","content":{"type":"text","text":visible}}]
    })
}

fn code(tool: &Tool) -> Vec<&str> {
    tool.parts
        .iter()
        .filter_map(|part| match part {
            Part::Code(output) => Some(output.text.as_ref()),
            _ => None,
        })
        .collect()
}

#[test]
fn empty_typed_command_output_never_exposes_the_transport_envelope() {
    let empty = command("true", "completed", 0, "", "");
    let tool = Tool::new(&empty);
    assert_eq!(tool.parts.len(), 1);
    assert_eq!(code(&tool), ["true"]);
}

#[test]
fn command_text_can_be_copied_without_a_simulated_prompt() {
    let value = command("printf OK", "completed", 0, "OK", "OK");
    assert_eq!(code(&Tool::new(&value)), ["printf OK", "OK"]);
}

#[test]
fn an_exit_summary_does_not_hide_the_error_returned_by_the_same_shell() {
    let failure = command(
        "probe",
        "failed",
        7,
        "process exited with status 7",
        "EXPECTED ERROR\n",
    );
    let tool = Tool::new(&failure);
    assert_eq!(code(&tool), ["probe", "EXPECTED ERROR"]);
    let specific = command("probe", "failed", 7, "Permission denied", "more details\n");
    assert_eq!(
        code(&Tool::new(&specific)),
        ["probe", "Permission denied", "more details"]
    );
    let silent = command("probe", "failed", 7, "process exited with status 7", "");
    assert_eq!(
        code(&Tool::new(&silent)),
        ["probe", "process exited with status 7"]
    );
    assert_eq!(tool.exit_code, Some(7));
}

#[test]
fn a_different_command_exit_status_or_chunk_cannot_inject_error_text() {
    let event = command("probe", "failed", 7, "exit 7", "OTHER RESULT");
    for (field, value) in [
        ("command", json!("another probe")),
        ("exit_code", json!(6)),
        ("terminal_status", json!("completed")),
        ("chunk_id", json!("")),
    ] {
        let mut mismatch = event.clone();
        let mut output: Value = serde_json::from_str(event["rawOutput"].as_str().unwrap()).unwrap();
        output[field] = value;
        mismatch["rawOutput"] = output.to_string().into();
        assert_eq!(code(&Tool::new(&mismatch)), ["probe", "exit 7"], "{field}");
    }
}

#[test]
fn command_output_keeps_duplicates_across_roles_but_removes_redundant_envelopes() {
    let matching = command("pwd", "failed", 1, "bad path", "bad path\r\n");
    assert_eq!(code(&Tool::new(&matching)), ["pwd", "bad path"]);
    let echo = command("who", "completed", 0, "who", "who");
    assert_eq!(code(&Tool::new(&echo)), ["who", "who"]);
    let mut stderr = json!({"kind":"execute","status":"failed","rawInput":{"command":"false"},"rawOutput":{"stderr":"denied"}});
    assert_eq!(code(&Tool::new(&stderr)), ["false", "denied"]);
    stderr["rawOutput"] = json!({"stdout":"prefix","stderr":"denied"});
    assert_eq!(code(&Tool::new(&stderr)), ["false", "prefix", "denied"]);
}

#[test]
fn only_settled_commands_without_deferred_details_are_silent() {
    let mut value = command("true", "completed", 0, "\r\n", "");
    assert!(Tool::new(&value).silent_command());
    value["detailResource"] = json!({"entryKey":"tool:sample"});
    assert!(!Tool::new(&value).silent_command());
    value["detailResource"] = Value::Null;
    value["status"] = "in_progress".into();
    assert!(!Tool::new(&value).silent_command());
    let out = command("true", "completed", 0, "answer", "answer");
    assert!(!Tool::new(&out).silent_command());
}

#[test]
fn structured_shell_data_is_not_parsed_out_of_displayed_text_or_ordinary_json() {
    let body = r#"{"output":"result","status":"failed"}"#;
    let mut value = command("echo", "completed", 0, body, "hidden");
    assert_eq!(code(&Tool::new(&value)), ["echo", body]);
    value["content"] = Value::Null;
    value["rawOutput"] = body.into();
    assert_eq!(code(&Tool::new(&value)), ["echo", body]);
}

#[test]
fn selectable_edit_lines_exclude_patch_markers_without_losing_real_prefixes() {
    let tool = Tool::new(&json!({"kind":"edit","content":[
        {"type":"diff","path":"demo.rs","oldText":"    old();\n","newText":"    run();\n++count;\n// 🦐\n"}
    ]}));
    let text = code(&tool);
    assert!(
        text.is_empty(),
        "selecting code from a raw patch also selects the gutters"
    );
    assert_eq!((tool.added, tool.removed), (3, 1));
}

#[test]
fn two_files_with_identical_edits_have_independent_selections() {
    let tool = Tool::new(&json!({"kind":"edit","content":[
        {"type":"diff","path":"demo.rs","oldText":"a","newText":"b"},
        {"type":"diff","path":"demo.ts","oldText":"a","newText":"b"}
    ]}));
    assert_eq!(tool.parts.len(), 4);
}
