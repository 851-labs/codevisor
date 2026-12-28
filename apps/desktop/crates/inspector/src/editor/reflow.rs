use super::{Context, EditorState, RopeExt, Window};
use gpui_component::input::{BufferPoint, DisplayPoint};

pub(super) fn set_wrap(
    editor: &mut EditorState,
    wrap: bool,
    window: &mut Window,
    cx: &mut Context<EditorState>,
) {
    let anchor = Anchor::capture(editor);
    editor.set_soft_wrap(wrap, window, cx);
    if let Some(anchor) = anchor {
        let display = editor.display_map().buffer_pos_to_display_pos(anchor.point);
        let y = anchor.previous_y - display.row as f64 * anchor.height;
        editor.set_scroll_y_f64(y.min(0.), cx);
    }
}

struct Anchor {
    point: BufferPoint,
    previous_y: f64,
    height: f64,
}

impl Anchor {
    fn capture(editor: &EditorState) -> Option<Self> {
        let map = editor.display_map();
        let height = f64::from(f32::from(editor.line_height()?));
        let viewport = f64::from(f32::from(editor.input_bounds().size.height));
        if height <= 0. || viewport < height || map.display_row_count() == 0 {
            return None;
        }
        let y = editor.scroll_y_f64();
        let caret = editor.text().offset_to_point(editor.cursor());
        let point = BufferPoint::new(caret.row, caret.column);
        let row = map.buffer_pos_to_display_pos(point).row;
        let previous_y = y + row as f64 * height;
        if previous_y >= 0.
            && previous_y + height <= viewport
            && !map.is_buffer_line_hidden(point.line)
        {
            return Some(Self {
                point,
                previous_y,
                height,
            });
        }
        let first = ((-y / height).floor() as usize).min(map.display_row_count() - 1);
        let point = map.display_pos_to_buffer_pos(DisplayPoint::new(first, 0));
        Some(Self {
            point,
            previous_y: y + first as f64 * height,
            height,
        })
    }
}

#[cfg(all(test, feature = "ui-frames"))]
mod tests {
    use super::*;
    use gpui::{Entity, TestAppContext, div, prelude::*, px, relative};
    use gpui_component::input::Editor;

    struct Page(Entity<EditorState>);

    impl Render for Page {
        fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
            div().w(px(430.)).h(px(246.)).child(
                Editor::new(&self.0)
                    .appearance(false)
                    .bordered(false)
                    .text_size(px(13.))
                    .line_height(px(16.))
                    .w_full()
                    .h(relative(1.)),
            )
        }
    }

    fn check_wrap(caret: usize, scroll: Option<usize>) {
        let mut app = TestAppContext::single();
        app.update(gpui_component::init);
        let (page, cx) = app.add_window_view(|window, cx| {
            Page(cx.new(|cx| {
                EditorState::new(window, cx)
                    .line_number(true)
                    .soft_wrap(false)
            }))
        });
        let editor = cx.update(|window, cx| {
            let editor = page.read(cx).0.clone();
            editor.update(cx, |state, cx| {
                let long = "Café and an apple tree. ".repeat(9);
                let content = format!("short\n{long}\n").repeat(160);
                state.set_value(content, window, cx);
                let start = state.text().line_start_offset(caret);
                state.set_selected_range(start..start, cx);
            });
            window.draw(cx).clear(cx);
            {
                let top = scroll.unwrap_or_else(|| caret.saturating_sub(8));
                editor.update(cx, |state, cx| {
                    state.set_scroll_y_f64(-(top as f64) * 16., cx)
                });
                window.draw(cx).clear(cx);
            }
            editor
        });
        let target = scroll.unwrap_or(caret);
        let (position, selection) = cx.update(|window, cx| {
            window.draw(cx).clear(cx);
            let state = editor.read(cx);
            (
                state
                    .row_bounds(target)
                    .expect("initial target visible")
                    .top(),
                state.selected_range(),
            )
        });
        for wrap in [true, false] {
            cx.update(|window, cx| {
                editor.update(cx, |state, cx| set_wrap(state, wrap, window, cx));
                window.draw(cx).clear(cx);
            });
            cx.update(|window, cx| {
                window.draw(cx).clear(cx);
                let state = editor.read(cx);
                assert_eq!(state.selected_range(), selection);
                #[cfg(target_os = "macos")]
                {
                    let range = state.visible_row_range().unwrap();
                    let labels = crate::editor::view::numbers::labels(state, range.clone());
                    let visible = range
                        .filter_map(|i| state.row_bounds(i).map(|rect| (i + 1, rect.top())))
                        .collect::<Vec<_>>();
                    assert_eq!(labels, visible);
                    assert!(
                        !labels.is_empty()
                            && labels
                                .windows(2)
                                .all(|pair| pair[1].1 - pair[0].1 >= px(16.))
                    );
                }
                let top = state
                    .row_bounds(target)
                    .expect("target remains in view")
                    .top();
                assert!(
                    (top - position).abs() < px(1.),
                    "expected {position:?}, got {top:?}"
                );
            });
        }
    }

    #[test]
    fn wrap_keeps_the_visible_caret_at_its_previous_height() {
        check_wrap(196, None);
    }

    #[test]
    fn wrap_keeps_the_top_line_when_the_reader_scrolled_away_from_the_caret() {
        check_wrap(0, Some(140));
    }
}
