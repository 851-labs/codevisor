use super::Schedule;

#[test]
fn quiet_root_backs_off_then_observed_changes_request_a_quick_follow_up() {
    let mut schedule = Schedule::default();
    let mut requests = Vec::new();
    for now in 1..=120 {
        if schedule.tick()
            && let Some(path) = schedule.choose(&["root"])
        {
            assert_eq!(path, "root");
            requests.push(now);
            schedule.finished(now == 58);
        }
    }
    assert_eq!(requests, [4, 12, 28, 58, 62, 70, 86, 116]);
}

#[test]
fn visible_folders_take_turns_and_even_a_busy_tree_is_throttled() {
    let mut schedule = Schedule::default();
    let mut requests = Vec::new();
    for now in 1..=56 {
        if schedule.tick()
            && let Some(folder) = schedule.choose(&["root", "a", "b", "c", "d", "e", "f"])
        {
            requests.push((now, folder));
            schedule.finished(true);
        }
    }
    assert_eq!(requests.len(), 14);
    assert_eq!(requests[0], (4, "root"));
    assert_eq!(requests[1], (8, "a"));
    assert_eq!(requests[7], (32, "root"));
    assert_eq!(requests.last(), Some(&(56, "f")));
}

#[test]
fn a_changed_viewport_does_not_keep_old_directory_names() {
    let mut schedule = Schedule::default();
    for folder in ["old", "new"] {
        for _ in 0..4 {
            schedule.tick();
        }
        assert_eq!(schedule.choose(&[]), None);
        assert_eq!(schedule.choose(&[folder]), Some(folder));
        schedule.finished(true);
    }
}

#[test]
fn a_quiet_folder_only_rebuilds_candidates_when_a_read_is_due() {
    let mut schedule = Schedule::default();
    let mut scans = vec![];
    for now in 1..=60 {
        if schedule.tick() {
            scans.push(now);
            assert_eq!(schedule.choose(&["root"]), Some("root"));
            schedule.finished(false);
        }
    }
    assert_eq!(scans, [4, 12, 28, 58]);
}
