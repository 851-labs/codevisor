use super::*;
use desktop_ui::column;
use gpui::{ListAlignment, ListOffset, ListState, Render, TestAppContext, canvas, div, list, px};

#[derive(Default)]
struct Painted {
    button: Cell<Option<Bounds<Pixels>>>,
    rows: RefCell<Vec<(usize, Bounds<Pixels>)>>,
}

struct SidebarList {
    list: ListState,
    layout: Rc<RefCell<Layout>>,
    painted: Rc<Painted>,
}

impl Render for SidebarList {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        self.layout = Rc::default();
        self.painted = Rc::default();
        let frame = Frame {
            layout: self.layout.clone(),
            generation: Weak::new(),
            revision: Weak::new(),
            lifted: None,
        };
        let painted = self.painted.clone();
        let items = list(self.list.clone(), move |index, _, _| {
            let line = column().w_full().pb(px(2.)).when(index == 0, |line| {
                let button = painted.clone();
                line.child(
                    canvas(
                        |_, _, _| (),
                        move |bounds, _, _, _| button.button.set(Some(bounds)),
                    )
                    .w_full()
                    .h(px(30.)),
                )
            });
            let rows = painted.clone();
            let item = canvas(
                |_, _, _| (),
                move |bounds, _, _, _| rows.rows.borrow_mut().push((index, bounds)),
            )
            .w_full()
            .h(px(80.));
            frame
                .row(index)
                .measure(Row::Bot(index), line.child(item))
                .into_any_element()
        });
        div().p(px(42.)).child(
            div()
                .w(px(230.))
                .h(px(210.))
                .child(items.size_full().px(px(8.)).py(px(8.))),
        )
    }
}

#[test]
fn drag_frames_match_painted_rows_before_and_after_list_scroll() {
    let mut app = TestAppContext::single();
    let list = ListState::new(40, ListAlignment::Top, px(48.));
    let (view, cx) = app.add_window_view(|_, _| SidebarList {
        list: list.clone(),
        layout: Rc::default(),
        painted: Rc::default(),
    });
    for (first, offset) in [(0, 0.), (8, 15.), (0, 0.)] {
        cx.update(|window, cx| {
            list.scroll_to(ListOffset {
                item_ix: first,
                offset_in_item: px(offset),
            });
            window.refresh();
            window.draw(cx).clear(cx);
            let view = view.read(cx);
            let layout = view.layout.borrow();
            let rows = view.painted.rows.borrow();
            let &(index, bounds) = rows.first().unwrap();
            assert_eq!(index, first);
            assert_eq!(layout.pressed(index, bounds.center()), Some(bounds));
            assert_eq!(bounds.size.height, px(80.));
            if first == 0 {
                let button = view.painted.button.get().unwrap();
                assert!(layout.pressed(index, button.center()).is_none());
            }
        });
    }
}
