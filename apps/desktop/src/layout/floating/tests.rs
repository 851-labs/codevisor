use super::*;
use crate::layout::Direction;

const AREA: Size = Size {
    width: 960.,
    height: 720.,
};

fn setup() -> Layout {
    let mut layout = Layout::default();
    layout.reconcile(["chat", "file", "web", "next"]);
    layout.group("file", "chat", Direction::Right);
    layout.group("web", "file", Direction::Down);
    layout
}

#[test]
fn float_is_a_projection_and_returning_restores_the_same_tab_and_split_ratios() {
    let mut layout = setup();
    let original = layout.active().unwrap().clone();
    let tab = layout.tab_id(&original).to_owned();
    assert!(!layout.float("next"));
    assert!(layout.float("web"));
    assert!(!layout.float("web"));
    assert!(layout.float("file"));
    assert!(!layout.float("chat"));
    assert_eq!(*layout.docked().unwrap(), Tree::Leaf("chat".into()));
    assert_eq!(layout.active().unwrap(), &original);
    assert_eq!(layout.focus, "file");
    layout.select("web");
    assert_eq!(layout.cards().last().unwrap().pane, "web");
    layout.select("next");
    assert_eq!(layout.cards().count(), 0);
    assert_eq!(layout.tab_focus(&original), "web");
    layout.select("web");
    assert!(layout.dock("file"));
    assert!(layout.dock("web"));
    assert_eq!(*layout.docked().unwrap(), original);
    assert_eq!(layout.tab_id(&original), tab);
}

#[test]
fn remote_closes_and_detaches_never_leave_an_empty_tab_or_a_zombie_card() {
    let mut layout = setup();
    layout.float("chat");
    layout.float("file");
    layout.reconcile(["chat", "file", "next"]);
    assert!(layout.floating.is_empty());
    assert_eq!(*layout.docked().unwrap(), *layout.active().unwrap());
    layout.select("chat");
    assert!(layout.float("file"));
    layout.detach("chat");
    assert!(layout.floating.is_empty());
    layout.group("chat", "file", Direction::Left);
    assert!(layout.float("chat"));
    layout.reconcile(["file", "next"]);
    assert_eq!(layout.focus, "file");
    assert!(layout.floating.is_empty());
}

#[test]
fn moving_and_restoring_uses_workspace_local_order_and_drops_stale_or_duplicate_keys() {
    let mut layout = setup();
    layout.float("chat");
    let frame = Frame::initial(0, AREA);
    assert!(layout.place("chat", frame));
    assert!(!layout.place("chat", frame));
    layout.floating.push(layout.floating[0].clone());
    layout.floating.push(Card {
        pane: "missing".into(),
        frame: None,
    });
    let data = serde_json::to_vec(&layout).unwrap();
    let mut restored: Layout = serde_json::from_slice(&data).unwrap();
    restored.reconcile(["chat", "file", "web", "next"]);
    assert_eq!(
        restored.floating,
        [Card {
            pane: "chat".into(),
            frame: Some(frame)
        }]
    );
    assert!(!restored.place("next", frame));
    restored.select("next");
    assert_eq!(restored.cards().count(), 0);
}

#[test]
fn divider_lookup_finds_the_original_branch_after_a_leading_leaf_floats() {
    let mut layout = setup();
    layout.float("file");
    let tree = layout.tabs.iter_mut().find(|t| t.contains("chat")).unwrap();
    tree.resize("chat", "web", 0.64);
    let docked = layout.docked().unwrap();
    assert!(matches!(docked.as_ref(), Tree::Split{ratio,..} if *ratio==0.64));
    layout.dock("file");
    assert!(
        matches!(layout.active().unwrap(), Tree::Split{ratio,second,..} if *ratio==0.64 && matches!(second.as_ref(),Tree::Split{ratio,..} if *ratio==0.5))
    );
}

#[test]
fn default_cascade_drag_limits_edge_snapping_and_small_windows_match_the_host() {
    let initial = Frame::initial(0, AREA);
    assert_eq!(
        initial,
        Frame {
            x: 528.,
            y: 12.,
            width: 420.,
            height: 480.
        }
    );
    assert_eq!(
        Frame::initial(1, AREA),
        Frame {
            x: 500.,
            y: 40.,
            ..initial
        }
    );
    assert_eq!(
        initial.drag(Handle::MOVE, -16., 16., AREA).snap(AREA),
        initial
    );
    let shifted = initial.drag(Handle::MOVE, -17., 17., AREA);
    assert_eq!(shifted.snap(AREA), shifted);
    assert_eq!(
        initial.drag(Handle::MOVE, -1000., 1000., AREA),
        Frame {
            x: 12.,
            y: 228.,
            ..initial
        }
    );
    assert_eq!(initial.drag(Handle::MOVE, f32::NAN, 0., AREA), initial);
    let small = Size {
        width: 250.,
        height: 175.,
    };
    assert!(!small.fits());
    assert!(
        Size {
            width: 304.,
            height: 204.
        }
        .fits()
    );
    assert_eq!(
        initial.clamp(small),
        Frame {
            x: 12.,
            y: 12.,
            width: 226.,
            height: 151.
        }
    );
    assert_eq!(initial.clamp(Size::default()).width, 0.);
}

#[test]
fn resizing_from_any_edge_keeps_the_opposite_edge_fixed_and_respects_minimum_size() {
    for hx in -1..=1 {
        for hy in -1..=1 {
            if hx == 0 && hy == 0 {
                continue;
            }
            let original = Frame::initial(1, AREA);
            let small = original.drag(Handle(hx, hy), -1000. * hx as f32, -1000. * hy as f32, AREA);
            let large = original.drag(Handle(hx, hy), 1000. * hx as f32, 1000. * hy as f32, AREA);
            assert_eq!(small.width, if hx == 0 { original.width } else { 280. });
            assert_eq!(small.height, if hy == 0 { original.height } else { 180. });
            for f in [small, large] {
                assert!(
                    f.x >= 12. && f.y >= 12. && f.x + f.width <= 948. && f.y + f.height <= 708.
                );
                if hx < 0 {
                    assert_eq!(f.x + f.width, original.x + original.width)
                } else {
                    assert_eq!(f.x, original.x)
                }
                if hy < 0 {
                    assert_eq!(f.y + f.height, original.y + original.height)
                } else {
                    assert_eq!(f.y, original.y)
                }
            }
        }
    }
}
