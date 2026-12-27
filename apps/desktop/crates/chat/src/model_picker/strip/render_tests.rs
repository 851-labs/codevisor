use super::*;
use gpui::{Bounds, Modifiers, Render, TestAppContext, div};
use std::{cell::RefCell, rc::Rc};

#[derive(Default)]
struct Geometry {
    row: Vec<Bounds<Pixels>>,
    chips: Vec<Bounds<Pixels>>,
    presses: Vec<&'static str>,
}

struct Toolbar {
    width: Pixels,
    geometry: Rc<RefCell<Geometry>>,
}

impl Render for Toolbar {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let geometry = self.geometry.clone();
        row()
            .w(self.width)
            .h(px(26.))
            .gap(GAP)
            .child(div().flex_none().size(px(26.)))
            .child(picker_strip(cx, |this, inner, width, window, cx| {
                let summary = "High";
                let layout = ChipLayout::new(width, true, Some(summary), false, window);
                let model = PickerChip::Model(Some(("muse-code", "A model with a long title")));
                let parameters = PickerChip::Parameters(summary);
                let mut controls = inner;
                for (name, chip) in [("model", model), ("parameters", parameters)] {
                    let geometry = this.geometry.clone();
                    controls =
                        controls.child(chip.popover(None, false, layout, cx, move |open, _, _| {
                            if *open {
                                geometry.borrow_mut().presses.push(name);
                            }
                        }));
                }
                let geometry = this.geometry.clone();
                controls.on_children_prepainted(move |bounds, _, _| {
                    geometry.borrow_mut().chips = bounds.to_vec();
                })
            }))
            .child(div().flex_none().size(px(26.)))
            .on_children_prepainted(move |bounds, _, _| {
                geometry.borrow_mut().row = bounds.to_vec();
            })
    }
}

#[test]
fn compacting_and_expanding_keeps_both_picker_actions_between_attach_and_send() {
    let mut app = TestAppContext::single();
    app.update(gpui_component::init);
    let geometry = Rc::new(RefCell::new(Geometry::default()));
    let (view, cx) = app.add_window_view(|_, _| Toolbar {
        width: px(520.),
        geometry: geometry.clone(),
    });
    for width in [520., 138., 178., 520.] {
        cx.update(|window, cx| {
            view.update(cx, |view, cx| {
                view.width = px(width);
                cx.notify();
            });
            window.draw(cx).clear(cx);
        });
        let (model, parameters) = {
            let layout = geometry.borrow();
            let [attach, strip, send] = layout.row.as_slice() else {
                panic!("Missing action")
            };
            let [model, parameters] = layout.chips.as_slice() else {
                panic!("Missing picker")
            };
            assert_eq!(send.right() - attach.left(), px(width));
            assert!(attach.right() <= strip.left() && strip.right() <= send.left());
            assert!(model.left() >= strip.left() && parameters.right() <= strip.right());
            assert!(model.right() <= parameters.left());
            assert!(model.size.width >= ICON + 2. * INSET);
            assert!(parameters.size.width >= ELLIPSIS + 2. * INSET);
            (model.center(), parameters.center())
        };
        cx.simulate_click(model, Modifiers::default());
        cx.simulate_click(parameters, Modifiers::default());
        assert_eq!(geometry.borrow().presses, ["model", "parameters"]);
        geometry.borrow_mut().presses.clear();
    }
}
