use super::Output;
use gpui::{
    Context, IntoElement, Modifiers, Render, TestAppContext, Window, div, point, prelude::*, px,
};

struct View(Output);

impl Render for View {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        div().child(
            div()
                .w(px(320.))
                .debug_selector(|| "result".into())
                .child(self.0.integration_panel("test-result", cx).unwrap()),
        )
    }
}

fn test_app() -> TestAppContext {
    let app = TestAppContext::single();
    app.update(|cx| {
        gpui_component::init(cx);
        let dimensions = include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../dimensions.json"
        ));
        cx.set_global(serde_json::from_str::<desktop_ui::Dimensions>(dimensions).unwrap());
    });
    app
}

#[test]
fn monospace_output_keeps_blank_lines_and_copies_the_exact_contents() {
    let mut app = test_app();
    let text = "  hello 🌿\n\n\t[example](url)\n";
    let (_, cx) = app.add_window_view(|_, _| View(Output::new("Result", text.into(), "")));
    cx.run_until_parked();
    assert_eq!(
        cx.debug_bounds("result").unwrap().size.height,
        px(4. * 14. + 12.)
    );
    let copy = point(px(304.), px(12.));
    cx.simulate_mouse_move(copy, None, Modifiers::none());
    cx.run_until_parked();
    cx.simulate_click(copy, Modifiers::none());
    assert_eq!(cx.read_from_clipboard().unwrap().text().unwrap(), text);
}

#[test]
fn the_viewport_is_bounded_and_large_outputs_keep_their_page_controls() {
    let mut app = test_app();
    app.update(|cx| {
        for text in [
            String::new(),
            "a".repeat(super::PAGE_BYTES + 1),
            "b\n".repeat(super::PAGE_LINES + 1),
        ] {
            assert!(
                Output::new("Result", text, "")
                    .integration_panel("test", cx)
                    .is_none()
            );
        }
    });
    let (_, cx) = app.add_window_view(|_, _| View(Output::new("Result", "line\n".repeat(50), "")));
    cx.run_until_parked();
    assert_eq!(cx.debug_bounds("result").unwrap().size.height, px(324.));
}
