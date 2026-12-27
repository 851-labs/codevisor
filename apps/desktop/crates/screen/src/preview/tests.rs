use super::{
    activity::Dismissal,
    layout::{Corner, Handle},
    *,
};
use crate::{api::Reply, session::Phase};
use gpui::{point, px, size};
use serde_json::json;
use std::time::{Duration, Instant};

const CHAT: &str = "FCD47D0B-93CE-4517-84CF-F0EA82370C34";
const WINDOW: &str = "computer-use:fcd47d0b-93ce-4517-84cf-f0ea82370c34";
const OTHER: &str = "computer-use:00000000-0000-4000-8000-000000000002";

fn target() -> Target {
    Target::ComputerUse(Uuid::parse_str(CHAT).unwrap())
}

fn machine() -> Machine {
    Machine {
        id: "peer".into(),
        machine_id: Some("instance".into()),
        name: "Remote".into(),
        platform: "windows".into(),
        version: "1".into(),
        icon: None,
        features: vec!["computer-use-stream-v1".into()],
    }
}

fn reply(provider: &str, status: &str, ids: &[&str]) -> Reply {
    let displays: Vec<_> = ids
        .iter()
        .map(|id| json!({"id":id, "name":"Editor", "width":640, "height":400}))
        .collect();
    serde_json::from_value(json!({
        "version":1, "provider":provider, "status":status, "displays":displays
    }))
    .unwrap()
}

#[test]
fn only_a_remote_chat_with_streaming_can_offer_a_preview() {
    let remote = Client::new("https://remote.invalid", None).unwrap();
    let local = Client::new("http://[::1]", None).unwrap();
    let mut machine = machine();
    assert!(Source::for_chat(&local, &machine, None, CHAT).is_none());
    assert!(Source::for_chat(&remote, &machine, Some("peer"), CHAT).is_none());
    assert!(Source::for_chat(&remote, &machine, None, "draft").is_none());
    let source = Source::for_chat(&remote, &machine, Some("local"), CHAT).unwrap();
    assert_eq!(source.display, WINDOW);
    assert!(!source.supports_desktop);
    machine.features.push("screen-sharing-v1".into());
    assert!(
        Source::for_chat(&remote, &machine, None, CHAT)
            .unwrap()
            .supports_desktop
    );
    machine.features = vec!["live-preview-v1".into(), "screen-sharing-v1".into()];
    assert!(Source::for_chat(&remote, &machine, None, CHAT).is_none());
}

#[test]
fn reconnecting_restores_the_chat_corner_and_reset_clears_the_default_size() {
    let key = |machine: &Machine| {
        let client = Client::new("https://remote.invalid", None).unwrap();
        Source::for_chat(&client, machine, None, CHAT).unwrap().key
    };
    let mut history = History::default();
    let mut host = machine();
    let first = key(&host);
    let custom = Position {
        corner: Corner::BottomRight,
        area: Some(80000.),
    };
    history.remember(&first, Position::default(), custom);
    let reconnected = key(&host);
    assert_eq!(history.position(&reconnected).corner, Corner::BottomRight);
    host.id = "other".into();
    let other = key(&host);
    assert_eq!(history.position(&other).corner, Corner::TopRight);
    assert_eq!(history.position(&other).area, Some(80000.));
    history.remember(
        &reconnected,
        custom,
        Position {
            area: None,
            ..custom
        },
    );
    assert_eq!(history.position(&reconnected).area, None);
    assert_eq!(history.position(&other).area, None);
}

#[test]
fn the_only_eligible_vnc_stream_is_the_chat_window_by_itself() {
    let choose = |ids: &[&str]| {
        target().choose_display(
            &reply("vnc", "available", ids),
            [Some("vnc:screen".into()), Some(OTHER.into()), None],
        )
    };
    assert_eq!(choose(&[WINDOW]).unwrap().as_deref(), Some(WINDOW));
    for ids in [
        vec![],
        vec![OTHER],
        vec!["vnc:desktop"],
        vec!["vnc:screen"],
        vec![WINDOW, "vnc:screen"],
        vec![OTHER, WINDOW],
        vec![WINDOW, WINDOW],
    ] {
        assert!(choose(&ids).is_err());
    }
    let desktop = reply("vnc", "available", &["vnc:desktop", "vnc:screen"]);
    let saved = [Some("vnc:screen".into()), None, None];
    assert_eq!(
        Target::Desktop
            .choose_display(&desktop, saved)
            .unwrap()
            .as_deref(),
        Some("vnc:screen")
    );
    let simulator = Target::Simulator(CHAT.into());
    assert_eq!(
        simulator
            .choose_display(&desktop, Default::default())
            .unwrap(),
        None
    );
}

#[test]
fn a_host_notice_masks_the_live_frame_and_only_this_chats_display_can_reappear() {
    let mut offer = reply("native", "available", &[OTHER, WINDOW]);
    offer.provider = None;
    let selected = target()
        .choose_display(&offer, [Some(OTHER.into()), None, None])
        .unwrap();
    let mut snapshot = Snapshot {
        selected,
        displays: offer.displays.into(),
        phase: Phase::Live,
        ..Default::default()
    };
    assert!(Frame::from_snapshot(snapshot.clone(), WINDOW).is_none());
    snapshot.picture = Some(Arc::new(Picture::single(image::RgbaImage::new(2, 2))));
    snapshot.notice = Some("Editor is hidden".into());
    assert!(Frame::from_snapshot(snapshot.clone(), WINDOW).is_none());
    let (updates, state) = tokio::sync::watch::channel(snapshot);
    target()
        .announce(reply("native", "viewing", &[]), &updates)
        .unwrap();
    let frame = Frame::from_snapshot(state.borrow().clone(), WINDOW).unwrap();
    assert_eq!(frame.title, "Editor");
    let mut redirect = reply("native", "viewing", &[OTHER, WINDOW]);
    redirect.display = Some(redirect.displays[0].clone());
    assert!(target().announce(redirect, &updates).is_err());
    let mut snapshot = state.borrow().clone();
    assert_eq!(snapshot.selected.as_deref(), Some(WINDOW));
    snapshot.selected = Some(OTHER.into());
    assert!(Frame::from_snapshot(snapshot.clone(), WINDOW).is_none());
    snapshot.selected = Some(WINDOW.into());
    snapshot.phase = Phase::Reconnecting;
    assert!(Frame::from_snapshot(snapshot, WINDOW).is_none());
}

#[test]
fn a_hidden_window_gets_a_fresh_frame_deadline_only_when_the_host_resumes_capture() {
    let timeout = Duration::from_secs(10);
    let mut wait = CaptureWait::default();
    let mut view = Snapshot::default();
    assert_eq!(wait.extension(&view, timeout), None);
    view.notice = Some("Waiting for the window".into());
    for _ in 0..2 {
        assert_eq!(wait.extension(&view, timeout), Some(Duration::from_secs(2)));
    }
    view.announce(reply("native", "viewing", &[]));
    assert_eq!(wait.extension(&view, timeout), Some(timeout));
    assert_eq!(wait.extension(&view, timeout), None);
}

#[test]
fn closing_stays_closed_through_the_same_activity_and_unknown_statuses() {
    let mut dismissal = Dismissal::default();
    let target = target();
    let live = reply("vnc", "available", &[WINDOW]);
    let failed = reply("vnc", "permission-required", &[]);
    assert!(!dismissal.should_reopen(&target, &live));
    assert!(!dismissal.should_reopen(&target, &failed));
    assert!(!dismissal.should_reopen(&target, &live));
    assert!(!dismissal.should_reopen(&target, &reply("vnc", "unavailable", &[])));
    assert!(!dismissal.should_reopen(&target, &failed));
    assert!(!dismissal.should_reopen(&target, &reply("vnc", "available", &[OTHER])));
    assert!(dismissal.should_reopen(&target, &live));
}

fn placement() -> Placement {
    let mut placement = Placement::new(Position::default());
    placement.container = size(px(1000.), px(800.));
    placement
}

#[test]
fn moving_snaps_to_the_quadrant_above_the_composer_and_keeps_clear_when_it_grows() {
    let mut placement = placement();
    placement.composer_height = px(124.);
    let initial = placement.frame(1.6);
    assert_eq!(initial.origin, point(px(668.), px(12.)));
    assert_eq!(initial.size, size(px(320.), px(200.)));
    placement.press = point(px(738.), px(72.));
    let now = Instant::now();
    placement.drag(Handle(0, 0), initial, 1.6, point(px(300.), px(340.)), now);
    assert_eq!(placement.frame(1.6).origin, point(px(230.), px(280.)));
    assert!(placement.finish_drag(now));
    assert_eq!(placement.position.corner, Corner::BottomLeft);
    assert_eq!(placement.frame(1.6).origin, point(px(12.), px(488.)));
    placement.composer_height = px(220.);
    assert_eq!(placement.frame(1.6).bottom(), px(592.));
}

#[test]
fn a_flick_can_cross_the_midpoint_but_holding_the_card_stops_it() {
    let start = Instant::now();
    let moved = start + Duration::from_millis(25);
    for (release, corner) in [
        (moved, Corner::TopLeft),
        (moved + Duration::from_millis(500), Corner::TopRight),
    ] {
        let mut placement = placement();
        let initial = placement.frame(1.6);
        placement.drag(Handle(0, 0), initial, 1.6, point(px(-160.), px(0.)), start);
        placement.drag(Handle(0, 0), initial, 1.6, point(px(-250.), px(0.)), moved);
        assert!(placement.frame(1.6).center().x > px(500.));
        assert!(placement.finish_drag(release));
        assert_eq!(placement.position.corner, corner);
    }
}

#[test]
fn resizing_uses_the_dominant_axis_and_keeps_area_when_the_window_rotates() {
    let mut placement = placement();
    let now = Instant::now();
    let start = placement.frame(1.6);
    for (handle, dx, dy) in [
        (Handle(-1, 0), -80., 0.),
        (Handle(0, 1), 0., 50.),
        (Handle(-1, -1), 20., -50.),
    ] {
        placement.drag(handle, start, 1.6, point(px(dx), px(dy)), now);
        assert_eq!(placement.frame(1.6).size, size(px(400.), px(250.)));
    }
    placement.finish_drag(now);
    assert_eq!(placement.frame(0.625).size, size(px(250.), px(400.)));
    placement.drag(Handle(1, 0), start, 1.6, point(px(4000.), px(0.)), now);
    assert_eq!(placement.frame(1.6).size, size(px(586.), px(366.)));
    placement.cancel_drag();
    assert_eq!(placement.frame(1.6).size, size(px(400.), px(250.)));
    placement.container = size(px(102.), px(84.));
    let tiny = placement.frame(1.6);
    assert_eq!(tiny.origin, point(px(12.), px(12.)));
    assert_eq!(tiny.size, size(px(78.), px(60.)));
}
