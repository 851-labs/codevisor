use super::{Catalog, Detail, Runtime};
use crate::config::{Configuration, Pick};
use serde_json::json;

fn chat() -> Detail {
    serde_json::from_value(json!({
        "session":{"id":"conversation","harnessId":"codex","serverId":"host",
            "agentSessionId":"active","createdAt":"yesterday","cwd":"/code",
            "projectId":"project","harnessAccountId":"team","pendingPlanApproval":true,
            "configSelections":{"model":"swift"}},
        "eventCursor":30,"promptQueue":[],"items":[],
        "stateUpdates":[{"sessionUpdate":"current_mode_update","currentModeId":"plan"}]
    }))
    .unwrap()
}

fn response(account: &str, failed: bool) -> Catalog {
    let mut cap = json!({
        "harness":{"id":"codex","enabled":true,"auth":{"activeAccountId":account}},
        "configOptions":[], "inspectionFailed": failed,
    });
    if !failed {
        cap["modes"] = json!({"currentModeId":"work","availableModes":[
            {"id":"plan","name":"Plan","canonicalId":"plan"},
            {"id":"work","name":"Build","canonicalId":"fullAccess"}
        ]});
        cap["supportsSteering"] = true.into();
        cap["supportsGoals"] = true.into();
    }
    serde_json::from_value(json!({"harnesses":[cap]})).unwrap()
}

#[test]
fn failed_inspection_keeps_only_the_verified_chat_controls_and_live_mode() {
    let mut runtime = Runtime::default();
    let detail = chat();
    assert!(!runtime.apply(&detail, &mut response("team", false)));
    let mut missed = response("team", true);
    assert!(runtime.apply(&detail, &mut missed));
    let config = Configuration::resolve(&detail, missed.capability("codex"));
    assert_eq!(config.plan(), Some((true, Pick::Mode("work".into()))));
    assert!(config.steering && config.goals);
    assert!(config.options.is_empty());
    assert!(missed.capability("codex").unwrap().inspection_failed);
}

#[test]
fn failed_inspection_never_crosses_a_replaced_session_model_or_account() {
    let mut runtime = Runtime::default();
    let detail = chat();
    runtime.apply(&detail, &mut response("team", false));
    let changes: [fn(&mut Detail); 10] = [
        |d: &mut Detail| d.session.id = "different".into(),
        |d: &mut Detail| d.session.agent_session_id = "new".into(),
        |d: &mut Detail| d.session.server_id = "peer".into(),
        |d: &mut Detail| d.session.harness_account_id = Some("personal".into()),
        |d: &mut Detail| d.session.config_selections.clear(),
        |d: &mut Detail| d.session.cwd = "/another".into(),
        |d: &mut Detail| d.session.project_id = "another".into(),
        |d: &mut Detail| d.session.created_at = Some("today".into()),
        |d: &mut Detail| d.session.is_archived = Some(true),
        |d: &mut Detail| d.runner = true,
    ];
    for change in changes {
        let mut other = chat();
        change(&mut other);
        assert!(!runtime.apply(&other, &mut response("team", true)));
    }
    assert!(!runtime.apply(&detail, &mut response("personal", true)));
}

#[test]
fn a_successful_control_removal_and_a_replaced_account_both_retire_the_last_inspection() {
    let detail = chat();
    let mut disabled = response("team", true);
    disabled.harnesses[0].inspection_failed = false;
    let mut duplicate = response("team", true);
    duplicate.harnesses.push(duplicate.harnesses[0].clone());
    for mut replacement in [
        disabled,
        duplicate,
        response("new", true),
        Catalog::default(),
    ] {
        let mut runtime = Runtime::default();
        runtime.apply(&detail, &mut response("team", false));
        assert!(!runtime.apply(&detail, &mut replacement));
        assert!(!runtime.apply(&detail, &mut response("team", true)));
    }
}

#[test]
fn a_server_remembered_inspection_takes_precedence_over_earlier_local_controls() {
    let detail = chat();
    let mut runtime = Runtime::default();
    runtime.apply(&detail, &mut response("team", false));
    let mut remembered = response("team", true);
    let settings = json!([{"id":"model","name":"Model","currentValue":"updated","options":[]}]);
    remembered.harnesses[0].config_options = serde_json::from_value(settings).unwrap();
    assert!(!runtime.apply(&detail, &mut remembered));
    assert!(remembered.harnesses[0].modes.is_none());
    assert!(!remembered.harnesses[0].supports_steering);
}

#[test]
fn stale_cursors_and_expired_records_cannot_restore_or_replace_chat_controls() {
    let mut runtime = Runtime::default();
    let detail = chat();
    runtime.apply(&detail, &mut response("team", false));
    let mut old = chat();
    old.event_cursor -= 1;
    assert!(!runtime.apply(&old, &mut response("team", true)));
    runtime.apply(&old, &mut Catalog::default());
    assert!(runtime.apply(&detail, &mut response("team", true)));
    runtime.0.front_mut().unwrap().checked -= std::time::Duration::from_secs(301);
    assert!(!runtime.apply(&detail, &mut response("team", true)));
}

#[test]
fn a_mode_introduced_after_the_last_inspection_is_never_treated_as_an_exit() {
    let mut runtime = Runtime::default();
    let detail = chat();
    runtime.apply(&detail, &mut response("team", false));
    runtime.0[0]
        .modes
        .as_mut()
        .unwrap()
        .available_modes
        .retain(|m| m.id != "plan");
    let mut failed = response("team", true);
    assert!(runtime.apply(&detail, &mut failed));
    let config = Configuration::resolve(&detail, failed.capability("codex"));
    assert!(config.steering);
    assert!(config.plan().is_none());
}

#[test]
fn chat_controls_are_bounded_and_retired_with_the_connection_catalog() {
    let mut directories = super::super::Directories::default();
    let mut detail = chat();
    for index in 0..=super::MAX_CHATS {
        detail.session.id = index.to_string();
        directories
            .runtime
            .apply(&detail, &mut response("team", false));
    }
    assert_eq!(directories.runtime.0.len(), super::MAX_CHATS);
    assert!(
        directories
            .runtime
            .apply(&detail, &mut response("team", true))
    );
    detail.session.id = "0".into();
    assert!(
        !directories
            .runtime
            .apply(&detail, &mut response("team", true))
    );
    directories.invalidate();
    assert!(directories.runtime.0.is_empty());
}

#[test]
fn failed_inspection_restores_the_same_models_and_parameters_on_reopen() {
    let mut runtime = Runtime::default();
    let detail = chat();
    let mut live = response("team", false);
    let options = json!([
        {"id":"model","name":"Model","category":"model","currentValue":"swift",
            "options":[{"value":"swift","name":"Swift"},{"value":"fast","name":"Fast"}]},
        {"id":"level","name":"Effort","category":"model_config","currentValue":"normal",
            "options":[{"value":"normal","name":"Normal"}]}
    ]);
    live.harnesses[0].config_options = serde_json::from_value(options).unwrap();
    runtime.apply(&detail, &mut live);
    let mut failed = response("team", true);
    runtime.apply(&detail, &mut failed);
    let config = Configuration::resolve(&detail, failed.capability("codex"));
    assert_eq!(config.selected_model_name(&detail), Some("Swift"));
    assert_eq!(config.options.len(), 2);
    assert!(failed.harnesses[0].skills.is_none());
}

#[test]
fn oversized_or_unapplied_settings_are_not_reused_for_a_chat() {
    let mut oversized = response("team", false);
    oversized.harnesses[0]
        .modes
        .as_mut()
        .unwrap()
        .available_modes[1]
        .name = "n".repeat(256 * 1024);
    let mut unapplied = response("team", false);
    unapplied.harnesses[0]
        .unapplied_config_selections
        .insert("model".into(), "removed".into());
    let mut runtime = Runtime::default();
    let detail = chat();
    for mut latest in [oversized, unapplied] {
        runtime.apply(&detail, &mut response("team", false));
        runtime.apply(&detail, &mut latest);
        assert!(!runtime.apply(&detail, &mut response("team", true)));
    }
}
