use super::*;

fn document(values: Value) -> Preferences {
    let entries: Vec<_> = values.as_object().unwrap().iter().map(|(key, value)| {
        json!({"key": key, "value": value, "deleted": value.is_null(), "timestamp": {"wallMs": 10, "counter": 0, "deviceId": "other"}})
    }).collect();
    serde_json::from_value(json!({"namespace": "client-preferences", "entries": entries})).unwrap()
}

fn capture(state: &ServerState) -> Values {
    let mut values = Values::default();
    values.sidebar(state);
    values
}

fn merge(state: &mut ServerState, values: Value) {
    Incoming {
        document: &document(values),
        edits: &PreferenceEdits::default(),
    }
    .apply(state);
}

#[test]
fn sync_keeps_local_project_order_without_publishing_machine_specific_keys() {
    let project = "ef11ada6-72e3-4f47-ae4d-93d145a86d93";
    let order = vec![
        format!("project:project|mac|{project}"),
        "project:repo|team/app".to_owned(),
        format!("project:project|linux|{project}"),
    ];
    let mut state = ServerState {
        group_order: order.clone(),
        ..Default::default()
    };
    let expected = json!([project.to_ascii_uppercase(), "repo|team/app"]);
    assert_eq!(capture(&state).0["sidebar.projectOrder"], expected);
    merge(&mut state, json!({"sidebar.projectOrder": expected}));
    assert_eq!(state.group_order, order);
}

#[test]
fn sandbox_profiles_and_persistent_machines_share_one_order_without_duplicate_groups() {
    let order = vec![
        "machine:local".into(),
        "sandbox-profile:hosted".into(),
        "machine:peer".into(),
    ];
    let mut state = ServerState {
        group_order: order.clone(),
        ..Default::default()
    };
    let expected = json!(["local", "sandbox-profile:hosted", "peer"]);
    assert_eq!(capture(&state).0["sidebar.machineOrder"], expected);
    merge(&mut state, json!({"sidebar.machineOrder":expected}));
    assert_eq!(state.group_order, order);
    merge(
        &mut state,
        json!({"sidebar.machineOrder":["sandbox-profile:other","peer","sandbox-profile:other"]}),
    );
    assert_eq!(state.group_order, ["sandbox-profile:other", "machine:peer"]);
    merge(&mut state, json!({"sidebar.machineOrder":null}));
    assert!(state.group_order.is_empty());
}

#[test]
fn swift_workspace_and_project_ids_round_trip_without_changing_machine_ids() {
    let workspace = "FF0F08D5-C9D9-4C82-A79D-DC93036801AC";
    let project = "EF11ADA6-72E3-4F47-AE4D-93D145A86D93";
    let mut state = ServerState::default();
    let values = json!({
        "sidebar.grouping":"project",
        "sidebar.pinnedWorkspaces":[workspace],
        "sidebar.projectOrder":[project, "repo|github.com/example/Desk"],
        "sidebar.machineOrder":["Mac-One", workspace]
    });
    merge(&mut state, values.clone());
    assert!(state.pinned.contains(&workspace.to_ascii_lowercase()));
    assert_eq!(state.grouping, Grouping::Project);
    assert!(
        state
            .group_order
            .contains(&format!("project:{}", project.to_ascii_lowercase()))
    );
    assert!(state.group_order.contains(&format!("machine:{workspace}")));
    let saved = capture(&state);
    for (key, value) in values.as_object().unwrap() {
        assert_eq!(&saved.0[key.as_str()], value);
    }
}

#[test]
fn legacy_details_respect_handle_and_worktree_precedence_and_the_default_after_delete() {
    let mut state = ServerState::default();
    merge(
        &mut state,
        json!({"sidebar.rowDetails":["machine","worktree"]}),
    );
    assert_eq!(
        state.row_details,
        [RowDetail::Machine, RowDetail::Handle].into()
    );
    merge(
        &mut state,
        json!({"sidebar.rowDetails":["handle"], "sidebar.rowDetail.worktree":false}),
    );
    assert!(state.row_details.is_empty());
    merge(
        &mut state,
        json!({"sidebar.rowDetail.worktree":false, "sidebar.rowDetail.handle":true}),
    );
    assert_eq!(state.row_details, [RowDetail::Handle].into());
    merge(&mut state, json!({"sidebar.rowDetails":null}));
    assert_eq!(state.row_details, ServerState::default().row_details);
}

#[test]
fn absent_and_unknown_keys_stay_local_and_only_tombstones_reset_state() {
    let mut state = ServerState {
        grouping: Grouping::Machine,
        group_order: vec!["machine:keep".into(), "project:remove".into()],
        pinned: ["old".to_owned()].into(),
        ..Default::default()
    };
    merge(
        &mut state,
        json!({"sidebar.grouping":"unknown","sidebar.pinnedWorkspaces":[false],"sidebar.projectOrder":null}),
    );
    assert_eq!(state.grouping, Grouping::Machine);
    assert_eq!(state.group_order, ["machine:keep"]);
    assert!(state.pinned.contains("old"));
    merge(
        &mut state,
        json!({"sidebar.grouping":null,"sidebar.pinnedWorkspaces":null}),
    );
    assert_eq!(state.grouping, Grouping::Flat);
    assert!(state.pinned.is_empty());
}

#[test]
fn initial_load_and_pane_navigation_never_publish_changes() {
    let mut baseline = Values::default();
    let mut state = ServerState::default();
    let mut edits = PreferenceEdits::default();
    baseline
        .record(capture(&state), &Preferences::default(), &mut edits)
        .unwrap();
    state.selected = Some("host".into());
    state.sidebar = !state.sidebar;
    state.inspector = !state.inspector;
    state.sidebar_width = 448.;
    baseline
        .record(capture(&state), &Preferences::default(), &mut edits)
        .unwrap();
    assert!(edits.is_empty());
    state.grouping = Grouping::Machine;
    baseline
        .record(capture(&state), &Preferences::default(), &mut edits)
        .unwrap();
    assert!(edits.pending(GROUPING));
    assert!(!edits.pending(PINS));
    assert!(!edits.pending("sidebar.rowDetail.status"));
}

#[test]
fn a_refresh_preserves_independent_edits_and_pending_favorites() {
    let mut state = ServerState::default();
    let mut before = capture(&state);
    before.favorites(&[], Some(json!([])));
    state.grouping = Grouping::Machine;
    state.pinned.insert("local".into());
    let mut edits = PreferenceEdits::default();
    let mut after = capture(&state);
    after.favorites(
        &["current".into()],
        Some(json!([{"harnessID":"pi","modelValue":"model"}])),
    );
    before
        .record(after, &Preferences::default(), &mut edits)
        .unwrap();
    let remote = document(json!({
        "sidebar.grouping":"flat",
        "sidebar.pinnedWorkspaces":["remote"],
        "sidebar.rowDetail.handle":false,
        "composer.favoriteModels":[],
        "composer.favoriteProjects":["other"]
    }));
    let refresh = Incoming {
        document: &remote,
        edits: &edits,
    };
    refresh.apply(&mut state);
    assert_eq!(state.grouping, Grouping::Machine);
    assert_eq!(state.pinned, ["local".to_owned()].into());
    assert!(!state.row_details.contains(&RowDetail::Handle));
    assert!(refresh.models().is_none());
    assert!(refresh.list(PROJECTS).is_none());
}

#[test]
fn loading_model_history_is_not_a_favorite_edit_and_peer_reset_clears_only_favorites() {
    let mut before = Values::default();
    before.favorites(&[], None);
    let mut after = Values::default();
    after.favorites(&[], Some(json!([{"harnessID":"h","modelValue":"m"}])));
    let mut edits = PreferenceEdits::default();
    before
        .record(after, &Preferences::default(), &mut edits)
        .unwrap();
    assert!(edits.is_empty());
    let remote =
        document(json!({"composer.favoriteModels":null, "composer.favoriteProjects":null}));
    let refresh = Incoming {
        document: &remote,
        edits: &edits,
    };
    assert_eq!(refresh.models(), Some(json!([])));
    assert_eq!(refresh.list(PROJECTS), Some(vec![]));
}

#[test]
fn explicitly_choosing_flat_is_synced_even_if_the_previous_default_was_flat() {
    let mut state = ServerState::default();
    let mut before = capture(&state);
    let mut edits = PreferenceEdits::default();
    state.grouping_explicit = true;
    before
        .record(capture(&state), &Preferences::default(), &mut edits)
        .unwrap();
    assert!(edits.pending(GROUPING));
    assert_eq!(before.0[GROUPING], "flat");
    merge(&mut state, json!({"sidebar.grouping":null}));
    assert!(!state.grouping_explicit);
    merge(&mut state, json!({"sidebar.grouping":"flat"}));
    assert!(state.grouping_explicit);
}

#[test]
fn restarting_with_an_unsent_grouping_keeps_the_choice_while_accepting_other_changes() {
    let device = Uuid::from_u128(1);
    let mut state = ServerState {
        grouping: Grouping::Machine,
        grouping_explicit: true,
        ..Default::default()
    };
    state.preference_edits.bind(device);
    let mut previous = capture(&state);
    state.grouping = Grouping::Project;
    state.pinned.insert("first".into());
    let incoming = capture(&state);
    previous
        .record(
            incoming,
            &Preferences::default(),
            &mut state.preference_edits,
        )
        .unwrap();
    let persisted = serde_json::to_vec(&state).unwrap();
    let mut state: ServerState = serde_json::from_slice(&persisted).unwrap();
    state.preference_edits.bind(device);
    let snapshot = document(
        json!({"sidebar.grouping":"machine","sidebar.rowDetail.status":false,"sidebar.pinnedWorkspaces":["peer"]}),
    );
    Incoming {
        document: &snapshot,
        edits: &state.preference_edits.clone(),
    }
    .apply(&mut state);
    assert_eq!(state.grouping, Grouping::Project);
    assert_eq!(state.pinned, ["first".into()].into());
    assert!(!state.row_details.contains(&RowDetail::Status));
    let pending = state.preference_edits.begin().unwrap();
    assert!(pending.pending(GROUPING) && pending.pending(PINS));
    assert!(!pending.pending("sidebar.rowDetail.status"));
}
