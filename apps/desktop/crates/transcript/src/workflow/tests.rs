use super::*;
use crate::tool::Part;
use serde_json::json;

#[test]
fn skill_rows_name_the_action_without_repeating_the_gateway_request() {
    let mut event = json!({
        "kind":"other", "title":"mcp__codevisor__skills", "status":"in_progress",
        "rawInput":{"name":"  files  "}
    });
    assert_eq!(Tool::new(&event).title, "Reading the files skill…");
    event["status"] = "completed".into();
    event["rawOutput"] = json!([{"type":"text","text":"  # Files\n\nRead one file.  "}]);
    let row = Tool::new(&event);
    assert_eq!(row.title, "Read the files skill");
    assert!(
        matches!(row.parts.as_slice(),[Part::Code(body)] if body.text == "# Files\n\nRead one file.")
    );
    event["rawInput"] = json!({});
    assert_eq!(Tool::new(&event).title, "Listed skills");
    event["status"] = "failed".into();
    assert_eq!(Tool::new(&event).title, "Couldn’t list skills");
    event["title"] = "skills".into();
    event["status"] = "completed".into();
    event["_meta"] = json!({"codevisorSkill":{"name":"files","ok":false}});
    assert_eq!(Tool::new(&event).title, "Couldn’t read the files skill");
    event["_meta"] = json!({});
    assert_eq!(Tool::new(&event).title, "skills");
}

#[test]
fn tool_search_and_legacy_skill_names_are_classified_narrowly() {
    for (title, status, expected) in [
        ("tool_search", "completed", "Searched available tools"),
        (" ToolSearch ", "in_progress", "Searching available tools…"),
        ("herdman.skills", "in_progress", "Listing skills…"),
        ("codevisor__skills", "completed", "Listed skills"),
        (
            "codevisor_skills_extra",
            "completed",
            "codevisor_skills_extra",
        ),
        ("shell_execute", "completed", "shell_execute"),
    ] {
        let tool = Tool::new(&json!({"title":title,"status":status,"kind":"other"}));
        assert_eq!(tool.title, expected);
    }
}

#[test]
fn workflow_failure_titles_are_short_and_omit_inline_stack_frames() {
    let mut event = json!({"title":"execute","kind":"other","status":"failed","rawInput":{"description":"\n  Load data \nignored"},"_meta":{"codevisorExecution":{"state":"failed","error":"TypeError: Error: missing field at read (file:///private.js:1)"}}});
    assert_eq!(Tool::new(&event).title, "Load data — failed: missing field");
    event["_meta"]["codevisorExecution"]["error"] = "Reschedule at 4 pm".into();
    assert_eq!(
        Tool::new(&event).title,
        "Load data — failed: Reschedule at 4 pm"
    );
    event["_meta"]["codevisorExecution"]["error"] = "界".repeat(99).into();
    assert_eq!(
        Tool::new(&event).title,
        format!("Load data — failed: {}…", "界".repeat(79))
    );
}

#[test]
fn failed_workflow_does_not_present_internal_logs_in_place_of_an_error() {
    let event = json!({"kind":"other","title":"codevisor.execute","status":"failed","rawOutput":"{\"result\":null,\"logs\":[\"private detail\"]}"});
    let tool = Tool::new(&event);
    assert!(matches!(tool.parts.as_slice(),[Part::Code(body)] if body.text=="The workflow failed"));
}

#[test]
fn workflow_errors_keep_user_details_without_script_frames_and_plain_shell_is_unchanged() {
    let mut payload = json!({"title":"execute","kind":"other","status":"failed","rawInput":{"description":"Load data\nignored"},"_meta":{"codevisorExecution":{"state":"failed","error":"Error: offline\nplease retry\n  at helper (file.js:1)"}}});
    let workflow = Tool::new(&payload);
    assert_eq!(workflow.title, "Load data — failed: offline");
    assert!(
        matches!(&workflow.parts[..],[Part::Code(result)] if result.text=="Error: offline\nplease retry")
    );
    payload["title"] = "Bash".into();
    assert_eq!(Tool::new(&payload).title, "Bash");
}
