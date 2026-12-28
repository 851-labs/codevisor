use super::*;
use gpui::{Bounds, Modifiers, Pixels, Render, TestAppContext, point};
use std::{cell::RefCell, rc::Rc};

#[derive(Default)]
struct Result {
    targets: Vec<Bounds<Pixels>>,
    actions: Vec<Command>,
}

struct Toolbar {
    selected: Command,
    runner: bool,
    dense: bool,
    focus: FocusHandle,
    result: Rc<RefCell<Result>>,
}

impl Render for Toolbar {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let modes = Modes {
            selected: self.selected,
            runner: self.runner,
            dense: self.dense,
            focus: Some(&self.focus),
        };
        let result = self.result.clone();
        row()
            .w(px(112.))
            .h(px(36.))
            .children(modes.segments(cx, |button, command, _| {
                let result = self.result.clone();
                button.on_click(move |_, _, _| result.borrow_mut().actions.push(command))
            }))
            .on_children_prepainted(move |bounds, _, _| {
                result.borrow_mut().targets = bounds.to_vec()
            })
    }
}

#[test]
fn the_selected_segment_keeps_its_half_of_the_toolbar_under_keyboard_focus() {
    let mut app = TestAppContext::single();
    app.update(gpui_component::init);
    let result = Rc::new(RefCell::new(Result::default()));
    let (view, cx) = app.add_window_view(|_, cx| Toolbar {
        selected: Command::Code,
        runner: false,
        dense: false,
        focus: cx.focus_handle().tab_stop(true),
        result: result.clone(),
    });
    for selected in [Command::Code, Command::Bots] {
        for dense in [false, true] {
            cx.update(|window, cx| {
                view.update(cx, |view, cx| {
                    view.selected = selected;
                    view.dense = dense;
                    view.focus.focus(window, cx);
                    cx.notify();
                });
                window.draw(cx).clear(cx);
            });
            cx.simulate_keystrokes("left");
            cx.update(|window, cx| {
                assert!(view.read(cx).focus.is_focused(window));
                assert!(window.last_input_was_keyboard());
                window.draw(cx).clear(cx);
            });
            let targets = result.borrow().targets.clone();
            assert_eq!(targets.len(), 2);
            for target in &targets {
                assert_eq!(target.size.width, px(56.));
                assert_eq!(target.size.height, px(36.));
            }
            assert_eq!(targets[0].right(), targets[1].left());
            let seam = targets[1].left();
            let y = targets[0].center().y;
            cx.simulate_click(point(seam - px(1.), y), Modifiers::default());
            cx.simulate_click(point(seam, y), Modifiers::default());
            assert_eq!(result.borrow().actions, [Command::Bots, Command::Code]);
            result.borrow_mut().actions.clear();
        }
    }
    cx.update(|window, cx| {
        view.update(cx, |view, cx| {
            view.selected = Command::Code;
            view.runner = true;
            cx.notify();
        });
        window.draw(cx).clear(cx);
    });
    let targets = result.borrow().targets.clone();
    for bounds in targets {
        cx.simulate_click(bounds.center(), Modifiers::default());
    }
    assert_eq!(result.borrow().actions, [Command::Code]);
}
