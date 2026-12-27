use super::*;
use crate::layout::Direction;
use gpui::{point, px};

const START: Frame = Frame {
    x: 100.,
    y: 100.,
    width: 400.,
    height: 300.,
};

fn pointer(x: f32, y: f32) -> Point<Pixels> {
    point(px(x), px(y))
}

fn press(handle: Handle, position: Point<Pixels>) -> (Positioning, Drag) {
    let drag = Drag {
        owner: EntityId::from(12),
        workspace: "project".into(),
        pane: "file".into(),
        handle,
    };
    let mut floats = Positioning {
        area: Size {
            width: 1000.,
            height: 800.,
        },
        ..Default::default()
    };
    floats.press(drag.clone(), START, position);
    (floats, drag)
}

fn layout() -> Layout {
    let mut layout = Layout::default();
    layout.reconcile(["chat", "file", "next"]);
    layout.group("file", "chat", Direction::Right);
    assert!(layout.float("file"));
    assert!(layout.place("file", START));
    layout
}

#[test]
fn moving_recovers_from_clamping_and_snaps_only_at_the_release_position() {
    let (mut floats, drag) = press(Handle::MOVE, pointer(220.25, 119.5));
    assert!(floats.finish(None).is_none());
    assert!(floats.update(&drag, pointer(-300., 900.)));
    assert!(floats.update(&drag, pointer(140.25, 148.5)));
    assert_eq!(
        floats.live_frame("project", "file"),
        Some(Frame {
            x: 20.,
            y: 129.,
            ..START
        })
    );

    let placement = floats.finish(Some(pointer(141.25, 154.5))).unwrap();
    let mut layout = layout();
    assert!(placement.apply("project", &mut layout));
    assert_eq!(
        layout.cards().next().unwrap().frame,
        Some(Frame {
            x: 12.,
            y: 135.,
            ..START
        })
    );
    assert!(floats.live_frame("project", "file").is_none());
    assert!(floats.finish(None).is_none());
}

#[test]
fn resizing_uses_the_pressed_corner_after_hitting_the_minimum_and_never_snaps() {
    let (mut floats, drag) = press(Handle(-1, -1), pointer(107., 108.));
    assert!(floats.update(&drag, pointer(400., 390.)));
    assert_eq!(
        floats.live_frame("project", "file"),
        Some(Frame {
            x: 220.,
            y: 220.,
            width: 280.,
            height: 180.
        })
    );
    let placement = floats.finish(Some(pointer(28., 33.))).unwrap();
    assert_eq!(
        placement.frame,
        Frame {
            x: 21.,
            y: 25.,
            width: 479.,
            height: 375.
        }
    );
}

#[test]
fn unrelated_drags_and_clicks_cannot_commit_a_frame() {
    let (mut floats, drag) = press(Handle::MOVE, pointer(260., 120.));
    for other in [
        Drag {
            owner: EntityId::from(20),
            ..drag.clone()
        },
        Drag {
            workspace: "other".into(),
            ..drag.clone()
        },
        Drag {
            pane: "chat".into(),
            ..drag.clone()
        },
        Drag {
            handle: Handle(0, 1),
            ..drag.clone()
        },
    ] {
        assert!(!floats.update(&other, pointer(300., 180.)));
    }
    assert!(floats.finish(Some(pointer(261., 120.))).is_none());
    assert!(!floats.update(&drag, pointer(300., 180.)));
}

#[test]
fn a_completed_move_cannot_overwrite_a_different_workspace_or_a_hidden_card() {
    let (mut floats, drag) = press(Handle::MOVE, pointer(260., 120.));
    assert!(floats.update(&drag, pointer(330., 180.)));
    let placement = floats.finish(None).unwrap();
    let mut layout = layout();
    assert!(!placement.apply("other", &mut layout));
    layout.select("next");
    assert!(!placement.apply("project", &mut layout));
    layout.select("file");
    assert_eq!(layout.cards().next().unwrap().frame, Some(START));
}

#[test]
fn leaving_the_visible_tab_or_docking_ends_the_original_gesture() {
    for reason in ["tab", "workspace", "dock", "hidden"] {
        let (mut floats, drag) = press(Handle::MOVE, pointer(260., 120.));
        let mut layout = layout();
        assert!(floats.update(&drag, pointer(330., 180.)));
        floats.retain_mounted(Some("project"), Some(&layout));
        assert!(floats.live_frame("project", "file").is_some());
        match reason {
            "tab" => layout.select("next"),
            "dock" => assert!(layout.dock("file")),
            _ => (),
        }
        let workspace = match reason {
            "workspace" => Some("other"),
            "hidden" => None,
            _ => Some("project"),
        };
        floats.retain_mounted(workspace, Some(&layout));
        layout.select("file");
        if reason == "dock" {
            assert!(layout.float("file"));
        }
        floats.retain_mounted(Some("project"), Some(&layout));
        assert!(floats.live_frame("project", "file").is_none());
        assert!(!floats.update(&drag, pointer(340., 180.)));
        assert!(floats.finish(Some(pointer(350., 200.))).is_none());
    }
}
