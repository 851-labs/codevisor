use desktop_media::document::code::Header;
use gpui::{
    AppContext as _, Context, Entity, IntoElement, Modifiers, Render, TestAppContext,
    VisualTestContext, Window, div, point, prelude::*, px,
};
use gpui_base::text::{TextView, TextViewState, TextViewStyle};
use serde_json::Value;
use std::time::Duration;

struct Reply(Entity<TextViewState>);

impl Render for Reply {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        div().w(px(320.)).child(
            TextView::new(&self.0)
                .style(super::style(TextViewStyle::default(), cx))
                .code_block_actions(|block, _, _| Header::new(block.code(), block.lang()))
                .scrollable(false)
                .selectable(true),
        )
    }
}

fn buttons(cx: &mut VisualTestContext) -> Vec<String> {
    cx.run_until_parked();
    cx.update(|window, cx| {
        window.draw(cx).clear(cx);
        let tree: Value = serde_json::from_str(&window.debug_a11y_tree_json().unwrap()).unwrap();
        let mut labels: Vec<_> = tree["nodes"]
            .as_object()
            .unwrap()
            .values()
            .map(|node| &node["aria"])
            .filter(|aria| aria["role"] == "Button")
            .filter_map(|aria| aria["label"].as_str().map(str::to_string))
            .collect();
        labels.sort();
        labels
    })
}

#[test]
fn copy_confirms_only_the_clicked_fence_and_a_second_click_restarts_the_timer() {
    let mut app = TestAppContext::single();
    app.update(|cx| {
        gpui_component::init(cx);
        let defaults = include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../dimensions.json"
        ));
        cx.set_global(serde_json::from_str::<desktop_ui::Dimensions>(defaults).unwrap());
    });
    let (_, cx) = app.add_window_view(|_, cx| {
        let block = "```rust\n  hello 🌿\n```";
        Reply(cx.new(|cx| TextViewState::markdown(&format!("{block}\n\n{block}"), cx)))
    });
    cx.simulate_accessibility_activation();
    let ordinary = ["Copy code", "Copy code"];
    let confirmed = ["Copied", "Copy code"];
    assert_eq!(buttons(cx), ordinary);
    let click = point(px(290.), px(17.));
    cx.simulate_click(click, Modifiers::none());
    assert_eq!(buttons(cx), confirmed);
    assert_eq!(
        cx.read_from_clipboard().unwrap().text().unwrap(),
        "  hello 🌿"
    );
    cx.executor().advance_clock(Duration::from_millis(1000));
    cx.simulate_click(click, Modifiers::none());
    assert_eq!(buttons(cx), confirmed);
    cx.executor().advance_clock(Duration::from_millis(501));
    assert_eq!(buttons(cx), confirmed);
    cx.executor().advance_clock(Duration::from_millis(1000));
    assert_eq!(buttons(cx), ordinary);
}
