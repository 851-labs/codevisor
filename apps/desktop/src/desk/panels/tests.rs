use super::*;

#[test]
fn resizing_through_the_two_thresholds_leaves_an_independent_margin_for_each_column() {
    let mut panels = Panels::new(1280.);
    assert!(!panels.update(960.));
    assert!(panels.update(959.));
    assert!(panels.docks(Sidebar));
    assert!(!panels.docks(Inspector));
    assert!(!panels.update(720.));
    assert!(panels.update(719.));
    assert!(!panels.docks(Sidebar));
    assert!(!panels.update(760.));
    assert!(panels.update(761.));
    assert!(panels.docks(Sidebar));
    assert!(!panels.update(1000.));
    assert!(panels.update(1001.));
    assert_eq!(panels, Panels::new(1280.));
    for invalid in [0., -1., f32::NAN, f32::INFINITY] {
        assert!(!panels.update(invalid));
    }
}

#[test]
fn first_launch_keeps_both_panels_out_of_the_new_chat() {
    let mut state = ServerState::default();
    let mut panels = Panels::new(1280.);
    assert!(!panels.visible(Sidebar, &state));
    assert!(!panels.visible(Inspector, &state));
    panels.update(600.);
    panels.set(Sidebar, true, &mut state);
    assert!(panels.visible(Sidebar, &state));
    panels.update(1280.);
    assert!(!panels.visible(Sidebar, &state));
}

#[test]
fn only_one_drawer_opens_and_narrow_windows_keep_docked_preferences() {
    let mut state = ServerState {
        sidebar: true,
        ..Default::default()
    };
    let mut panels = Panels::new(540.);
    assert!(!panels.visible(Sidebar, &state));
    panels.set(Sidebar, true, &mut state);
    assert!(panels.visible(Sidebar, &state));
    panels.set(Inspector, true, &mut state);
    assert!(!panels.visible(Sidebar, &state));
    panels.set(Sidebar, false, &mut state);
    assert!(panels.visible(Inspector, &state));
    assert!(state.sidebar);
    assert!(!state.inspector);
    assert!(panels.update(900.));
    assert!(panels.visible(Sidebar, &state));
    assert!(panels.visible(Inspector, &state));
    panels.set(Sidebar, false, &mut state);
    panels.update(1200.);
    assert_eq!(panels.drawer, None);
    assert!(!panels.visible(Inspector, &state));
    assert!(!panels.visible(Sidebar, &state));
    assert!(!state.sidebar);
}

#[test]
fn dragging_columns_clamps_to_the_native_limits_and_only_saves_changed_widths() {
    let mut state = ServerState::default();
    assert_eq!(Sidebar.width(&state), 270.);
    assert_eq!(Inspector.width(&state), 260.);
    assert!(!Sidebar.resize(&mut state, f32::NAN));
    assert!(Sidebar.resize(&mut state, 25.));
    assert_eq!(Sidebar.width(&state), 260.);
    assert!(!Sidebar.resize(&mut state, 251.));
    assert!(Sidebar.resize(&mut state, 400.));
    assert_eq!(Sidebar.width(&state), 360.);
    assert!(Inspector.resize(&mut state, 500.));
    assert_eq!(Inspector.width(&state), 400.);
    assert!(Inspector.resize(&mut state, 202.));
    assert_eq!(Inspector.width(&state), 220.);
    assert!(Inspector.resize(&mut state, 300.2));
    assert!(!Inspector.resize(&mut state, 300.1));
}
