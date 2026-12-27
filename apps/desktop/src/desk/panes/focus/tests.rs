use super::*;
use crate::layout::Direction;
use gpui::{Entity, TestAppContext, VisualTestContext, div, px, size};

struct Surface {
    start: FocusHandle,
    actions: [FocusHandle; 2],
    entered: usize,
    covered: bool,
}

impl Surface {
    fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
        let start = cx.focus_handle().tab_stop(true);
        start.focus(window, cx);
        Self {
            start,
            actions: std::array::from_fn(|_| cx.focus_handle().tab_stop(true)),
            entered: 0,
            covered: false,
        }
    }
}

impl Render for Surface {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let owner = cx.weak_entity();
        let control = |key: &'static str, handle: &FocusHandle| {
            div().id(key).size(px(32.)).track_focus(handle)
        };
        div()
            .size_full()
            .child(control("start", &self.start))
            .child(PaneFocus {
                key: "card".into(),
                covered: self.covered,
                child: div()
                    .child(control("action", &self.actions[0]))
                    .child(div().child(control("close", &self.actions[1])))
                    .into_any_element(),
                entered: Some(move |_: &mut Window, cx: &mut App| {
                    let _ = owner.update(cx, |surface, _| surface.entered += 1);
                }),
            })
    }
}

fn mount(app: &mut TestAppContext) -> (Entity<Surface>, &mut VisualTestContext) {
    let (view, cx) = app.add_window_view(Surface::new);
    cx.simulate_resize(size(px(420.), px(320.)));
    cx.update(|window, cx| {
        window.activate_window();
        window.draw(cx).clear(cx);
    });
    (view, cx)
}

#[test]
fn tabbing_across_a_nested_card_keeps_the_exact_child_and_enters_only_once() {
    let mut app = TestAppContext::single();
    let (view, cx) = mount(&mut app);
    for (back, index, entries) in [
        (false, 0, 1),
        (false, 1, 1),
        (true, 0, 1),
        (true, 2, 1),
        (true, 1, 2),
    ] {
        cx.update(|window, cx| {
            if back {
                window.focus_prev(cx);
            } else {
                window.focus_next(cx);
            }
            window.draw(cx).clear(cx);
        });
        cx.update(|window, cx| {
            let s = view.read(cx);
            assert!(s.actions.get(index).unwrap_or(&s.start).is_focused(window));
            assert_eq!(s.entered, entries);
        });
    }
}

#[test]
fn a_popup_and_focus_restoration_do_not_reactivate_the_card() {
    let mut app = TestAppContext::single();
    let (view, cx) = mount(&mut app);
    for (covered, inside) in [(false, true), (true, false), (false, true)] {
        cx.update(|window, cx| {
            view.update(cx, |s, cx| {
                s.covered = covered;
                if inside {
                    s.actions[0].focus(window, cx)
                } else {
                    s.start.focus(window, cx)
                }
                cx.notify();
            });
            window.draw(cx).clear(cx);
        });
    }
    view.read_with(cx, |s, _| assert_eq!(s.entered, 1));
}

#[test]
fn changing_focus_during_the_frame_cancels_a_pending_selection() {
    let mut app = TestAppContext::single();
    let (view, cx) = mount(&mut app);
    cx.update(|window, cx| {
        view.read(cx).actions[1].clone().focus(window, cx);
        window.draw(cx).clear(cx);
        view.read(cx).start.clone().focus(window, cx);
    });
    view.read_with(cx, |s, _| assert_eq!(s.entered, 0));
}

#[test]
fn activation_requires_the_original_visible_workspace_tab_and_presentation() {
    let target = Target {
        workspace: "w".into(),
        pane: "card".into(),
        floating: true,
    };
    let mut layout = Layout::default();
    layout.reconcile(["main", "card", "other"]);
    layout.group("card", "main", Direction::Right);
    assert!(layout.float("card"));
    layout.select("main");
    assert!(target.selectable("w", &layout));
    assert!(!target.selectable("foreign", &layout));
    layout.select("other");
    assert!(!target.selectable("w", &layout));
    layout.select("card");
    assert!(!target.selectable("w", &layout));
    assert!(layout.dock("card"));
    layout.select("main");
    assert!(!target.selectable("w", &layout));
    let docked = Target {
        floating: false,
        ..target
    };
    assert!(docked.selectable("w", &layout));
    layout.reconcile(["main", "other"]);
    assert!(!docked.selectable("w", &layout));
}
