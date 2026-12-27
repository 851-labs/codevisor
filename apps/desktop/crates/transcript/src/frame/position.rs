use crate::HISTORY_OVERDRAW;
use gpui::{ListState, px};

pub(super) fn settled(list: &ListState, above_bottom: u16) -> bool {
    let first = list.logical_scroll_top().item_ix;
    let end = list.item_count();
    if (first..end).any(|i| list.bounds_for_item(i).is_none()) {
        list.scroll_to_end();
        return false;
    }
    let max = list.max_offset_for_scrollbar().y;
    let current = list.scroll_px_offset_for_scrollbar().y;
    let delta = super::adjustment(max.into(), current.into(), above_bottom);
    if delta.abs() <= 0.5 {
        return true;
    }
    list.scroll_by(px(delta.max(-HISTORY_OVERDRAW)));
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{
        Context, IntoElement, ListAlignment, Render, TestAppContext, Window, div, list, prelude::*,
    };

    struct History {
        list: ListState,
        width: f32,
    }

    impl Render for History {
        fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
            let pitch = if self.width > 300. { 42. } else { 84. };
            div().child(
                div().w(px(self.width)).h(px(260.)).child(
                    list(self.list.clone(), move |i, _, _| {
                        let height = if i == 78 { 324. } else { pitch };
                        div().h(px(height)).into_any_element()
                    })
                    .size_full(),
                ),
            )
        }
    }

    #[test]
    fn position_uses_the_measured_tail_even_after_a_resize() {
        let mut app = TestAppContext::single();
        let state = ListState::new(80, ListAlignment::Top, px(HISTORY_OVERDRAW));
        let (view, cx) = app.add_window_view(|_, _| History {
            list: state.clone(),
            width: 440.,
        });
        for (width, distance) in [(440., 462), (250., 462), (440., 2_200), (240., 140)] {
            cx.update(|window, cx| {
                view.update(cx, |view, cx| {
                    view.width = width;
                    cx.notify();
                });
                let mut ready = false;
                for _ in 0..16 {
                    window.refresh();
                    window.draw(cx).clear(cx);
                    if settled(&state, distance) {
                        ready = true;
                        break;
                    }
                }
                assert!(ready, "width {width} distance {distance}");
                let last = state.bounds_for_item(79).expect("measured last message");
                assert_eq!(
                    last.bottom() - state.viewport_bounds().bottom(),
                    px(f32::from(distance))
                );
            });
        }
    }
}
