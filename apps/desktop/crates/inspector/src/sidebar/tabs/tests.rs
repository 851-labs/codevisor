use super::{Available, Tab};

#[test]
fn first_and_last_keys_use_only_available_inspector_tabs() {
    for harness in [false, true] {
        for runner in [false, true] {
            let tabs = Available::new(harness, runner);
            for tab in tabs.iter() {
                assert_eq!(tabs.step(tab, "home"), Some(Tab::Info));
                assert_eq!(tabs.step(tab, "end"), Some(Tab::Files));
            }
            if !harness {
                assert_eq!(tabs.step(Tab::Harness, "home"), None);
            }
        }
    }
}

#[test]
fn enter_and_space_reactivate_only_the_current_available_tab() {
    let tabs = Available::new(false, false);
    for key in ["enter", "space"] {
        assert_eq!(tabs.step(Tab::Media, key), Some(Tab::Media));
        assert_eq!(tabs.step(Tab::Harness, key), None);
    }
}

#[test]
fn arrow_keys_follow_the_visible_tabs_and_stop_at_each_end() {
    let tabs = Available::new(false, false);
    assert_eq!(tabs.resolve(Tab::Harness), Tab::Info);
    assert_eq!(tabs.step(Tab::Info, "left"), None);
    assert_eq!(tabs.step(Tab::Info, "right"), Some(Tab::Machine));
    assert_eq!(tabs.step(Tab::Machine, "left"), Some(Tab::Info));
    assert_eq!(tabs.step(Tab::Files, "right"), None);

    let chat = Available::new(true, false);
    assert_eq!(chat.resolve(Tab::Harness), Tab::Harness);
    assert_eq!(chat.step(Tab::Machine, "left"), Some(Tab::Harness));
    assert_eq!(chat.step(Tab::Harness, "right"), Some(Tab::Machine));
}

#[test]
fn runner_navigation_skips_server_tabs_even_when_restoring_a_saved_selection() {
    let chat = Available::new(true, true);
    for saved in [Tab::Machine, Tab::Media, Tab::Links] {
        assert_eq!(chat.resolve(saved), Tab::Info);
    }
    assert_eq!(chat.step(Tab::Files, "left"), Some(Tab::Harness));
    assert_eq!(chat.step(Tab::Harness, "right"), Some(Tab::Files));
    let files = Available::new(false, true);
    assert_eq!(files.resolve(Tab::Harness), Tab::Info);
    assert_eq!(files.step(Tab::Info, "right"), Some(Tab::Files));
    assert_eq!(files.resolve(Tab::Files), Tab::Files);
}
