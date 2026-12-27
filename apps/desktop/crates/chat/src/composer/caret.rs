use gpui::{App, Entity, Pixels, Size, Window, px};
use gpui_component::input::TextareaState;
use std::cell::Cell;

#[derive(Clone, Copy, PartialEq)]
struct CaretLayout {
    size: Size<Pixels>,
    cursor: usize,
    row: usize,
}

pub(super) fn reveal(editor: &Entity<TextareaState>, window: &mut Window, cx: &mut App) {
    let previous = window.use_keyed_state(("composer-caret", editor.entity_id()), cx, |_, _| {
        Cell::new(None)
    });
    let input = editor.read(cx);
    let Some(geometry) = input.prepaint_caret_geometry() else {
        return;
    };
    let bounds = geometry.input_bounds();
    let cursor = input.cursor();
    let layout = CaretLayout {
        size: bounds.size,
        cursor,
        row: input.display_map().offset_to_display_row(cursor, false),
    };
    if input.is_composing() || previous.read(cx).replace(Some(layout)) == Some(layout) {
        return;
    }

    let caret = geometry.cursor_bounds();
    if caret.top() >= bounds.top() && caret.bottom() <= bounds.bottom() {
        return;
    }
    let line = geometry.line_height();
    let top = caret.center().y - bounds.top() - line / 2.;
    let target = top.clamp(px(0.), (bounds.size.height - line).max(px(0.)));
    let scroll = input.scroll_y_f64() + f64::from(f32::from(target - top));
    editor.update(cx, |editor, cx| editor.set_scroll_y_f64(scroll, cx));
    window.request_animation_frame();
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::composer;
    use gpui::{Context, Focusable, Render, TestAppContext, div, prelude::*};

    struct Composer(Entity<TextareaState>);

    impl Render for Composer {
        fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
            let field = composer::editor(&self.0, cx);
            div()
                .w(px(330.))
                .child(composer::editor_box(div(), &self.0, field, false))
        }
    }

    #[test]
    fn restoring_a_regular_draft_reveals_the_requested_end_without_grabbing_focus() {
        let mut app = TestAppContext::single();
        app.update(gpui_component::init);
        let (view, cx) =
            app.add_window_view(|window, cx| Composer(composer::new_editor(window, cx)));
        cx.update(|window, cx| {
            let editor = view.read(cx).0.clone();
            let text = ["A longer draft ✨"; 18].join("\n");
            for start in [false, true] {
                composer::set_editor_content(
                    &editor,
                    composer::restore(text.clone()),
                    start,
                    window,
                    cx,
                );
                window.draw(cx).clear(cx);
                window.draw(cx).clear(cx);
                let input = editor.read(cx);
                let geometry = input.prepaint_caret_geometry().unwrap();
                let caret = geometry.cursor_bounds();
                let bounds = geometry.input_bounds();
                assert_eq!(input.cursor(), if start { 0 } else { text.len() });
                assert!(caret.top() >= bounds.top());
                assert!(caret.bottom() <= bounds.bottom());
                assert!(!input.focus_handle(cx).is_focused(window));
            }
        });
    }
}
