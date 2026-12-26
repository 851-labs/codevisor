use super::*;
use crate::profile::Preferences;

#[test]
fn older_panel_choices_survive_until_each_is_changed() {
    let local = owner();
    let mut prefs: Preferences = serde_json::from_value(json!({
        "servers":{(local.state_key()):{"sidebar":true,"inspector":true,"sidebar_width":319}}
    }))
    .unwrap();
    let original = local.server_state(&prefs);
    assert!(original.sidebar && original.inspector);
    prefs.sidebar.edit(None).docked_sidebar = Some(false);
    let restored = local.server_state(&prefs);
    assert!(!restored.sidebar && restored.inspector);
    assert_eq!(restored.sidebar_width, 319.);
}

#[test]
fn returning_to_an_open_desk_applies_the_latest_fleet_choices_without_sharing_layouts() {
    let mut prefs = Preferences::default();
    let mut remote = owner();
    remote.route = Route::Relay {
        account: "one".into(),
        device: "two".into(),
    };
    let mut state = remote.server_state(&prefs);
    state.selected = Some("peer".into());
    let window = prefs.sidebar.edit(owner().direct_origin());
    window.docked_sidebar = Some(true);
    window.docked_inspector = Some(true);
    let mut prefs: Preferences =
        serde_json::from_slice(&serde_json::to_vec(&prefs).unwrap()).unwrap();
    remote.restore_panels(&mut state, &prefs);
    assert!(state.sidebar && state.inspector);
    assert_eq!(state.selected.as_deref(), Some("peer"));
    prefs.sidebar.edit(remote.direct_origin()).docked_inspector = Some(false);
    let local = owner().server_state(&prefs);
    assert!(local.sidebar && !local.inspector);
    assert!(local.selected.is_none());
}

#[test]
fn an_independent_server_cannot_restore_or_change_the_fleet_sidebar() {
    let mut prefs = Preferences::default();
    let mut direct = owner();
    direct.route = Route::Direct("https://one.test".into());
    prefs.sidebar.edit(None).docked_sidebar = Some(true);
    let state = direct.server_state(&prefs);
    assert!(!state.sidebar);
    let window = prefs.sidebar.edit(direct.direct_origin());
    window.docked_sidebar = Some(false);
    window.docked_inspector = Some(true);
    let state = owner().server_state(&prefs);
    assert!(state.sidebar && !state.inspector);
    assert!(direct.server_state(&prefs).inspector);
    direct.route = Route::Direct("https://two.test".into());
    assert!(!direct.server_state(&prefs).inspector);
}

#[test]
fn an_invalid_choice_leaves_the_other_panel_and_active_mode_intact() {
    let memory: Memory = serde_json::from_value(json!({
        "docked_sidebar":"hidden","docked_inspector":true,"mode":"chat"
    }))
    .unwrap();
    assert_eq!(memory.docked_sidebar, None);
    assert_eq!(memory.docked_inspector, Some(true));
    assert_eq!(memory.mode, Some(Mode::Bots));
}
