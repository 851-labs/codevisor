use super::slim_field;
use crate::{attachment_strip, composer};
use desktop_ui::{column, row};
use gpui::{
    Bounds, Context, Entity, Pixels, ScrollHandle, TestAppContext, Window, div, prelude::*, px,
};
use gpui_component::input::TextareaState;

#[test]
fn typing_keeps_the_placeholder_insets_and_leaves_room_for_send() {
    let empty = measure("", false);
    let typed = measure("Hello", false);

    for view in [&empty, &typed] {
        assert_eq!(view.field.size.height, px(36.));
        assert_eq!(view.text.left() - view.field.left(), px(14.));
        assert_eq!(view.text.top() - view.field.top(), px(10.));
        assert_eq!(view.field.bottom() - view.text.bottom(), px(10.));
    }
    assert_eq!(empty.field.right() - empty.text.right(), px(14.));

    let send = typed.send.unwrap();
    assert_eq!(typed.field.right() - send.right(), px(14.));
    assert_eq!(send.center().y, typed.text.center().y);
    assert!(typed.text.right() < send.left());
}

#[test]
fn attachments_clear_the_first_line_and_send_stays_by_the_last_line() {
    let view = measure("One\nTwo", true);
    let chips = view.chips.unwrap();
    let send = view.send.unwrap();

    assert_eq!(chips.top() - view.field.top(), px(14.));
    assert_eq!(chips.left(), view.text.left());
    assert_eq!(view.text.top() - chips.bottom(), px(10.));
    assert_eq!(view.field.bottom() - view.text.bottom(), px(10.));
    assert_eq!(view.text.size.height, px(32.));
    assert_eq!(send.center().y, view.text.bottom() - px(8.));
    assert!(chips.bottom() < send.top());
}

struct Geometry {
    field: Bounds<Pixels>,
    text: Bounds<Pixels>,
    send: Option<Bounds<Pixels>>,
    chips: Option<Bounds<Pixels>>,
}

fn measure(text: &str, has_chips: bool) -> Geometry {
    let mut app = TestAppContext::single();
    app.update(|cx| {
        gpui_component::init(cx);
        let defaults = include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../dimensions.json"
        ));
        cx.set_global(serde_json::from_str::<desktop_ui::Dimensions>(defaults).unwrap());
    });
    let (view, cx) = app.add_window_view(|window, cx| {
        let has_draft = !text.is_empty() || has_chips;
        let editor = composer::new_editor(window, cx);
        editor.update(cx, |editor, cx| {
            editor.set_placeholder("Message", window, cx);
            editor.set_value(text.to_owned(), window, cx);
        });
        Field {
            editor,
            surface: ScrollHandle::new(),
            send: has_draft.then(ScrollHandle::new),
            chips: has_chips.then(ScrollHandle::new),
        }
    });

    cx.update(|window, cx| {
        window.draw(cx).clear(cx);
        let view = view.read(cx);
        Geometry {
            field: view.surface.bounds(),
            text: view.editor.read(cx).text_bounds().unwrap(),
            send: view.send.as_ref().map(ScrollHandle::bounds),
            chips: view.chips.as_ref().map(ScrollHandle::bounds),
        }
    })
}

struct Field {
    editor: Entity<TextareaState>,
    surface: ScrollHandle,
    send: Option<ScrollHandle>,
    chips: Option<ScrollHandle>,
}

impl Render for Field {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let editor = composer::editor(&self.editor, cx);
        let input = column()
            .min_w_0()
            .when_some(self.chips.as_ref(), |input, chips| {
                input.child(attachment_strip(chips).child(div().size(px(56.))))
            })
            .child(composer::editor_box(div(), editor, true));
        let actions = self.send.as_ref().map(|send| {
            row()
                .flex_none()
                .child(composer::send_button(true, cx).track_scroll(send))
        });
        let field = slim_field(input, self.chips.is_some(), actions, cx)
            .id("slim-field")
            .track_scroll(&self.surface);
        row().w(px(240.)).items_end().child(field)
    }
}
