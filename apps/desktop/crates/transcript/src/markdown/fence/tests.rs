use desktop_media::document::code::Header;
use gpui::{
    AppContext as _, Bounds, Context, Entity, IntoElement, ListAlignment, ListState, Modifiers,
    Pixels, Point, Render, ScrollDelta, ScrollEvent, TestAppContext, VisualTestContext, Window,
    div, list, point, prelude::*, px, rems,
};
use gpui_base::text::{CaretAffinity, TextView, TextViewState, TextViewStyle};
use serde_json::Value;
use std::time::Duration;

struct Reply {
    text: Entity<TextViewState>,
    rows: ListState,
}

impl Render for Reply {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let text = self.text.clone();
        let style = super::style(TextViewStyle::default(), cx);
        div().w(px(368.)).h(px(180.)).child(
            list(self.rows.clone(), move |index, _, _| {
                if index != 0 {
                    return div()
                        .debug_selector(|| "next-row".into())
                        .h(px(200.))
                        .into_any_element();
                }
                let view = TextView::new(&text)
                    .style(style.clone())
                    .code_block_actions(|block, window, cx| {
                        let start = block.span.unwrap().start;
                        div().debug_selector(move || format!("copy-{start}")).child(
                            Header::new(block.code(), block.lang()).track_block(
                                Some(start),
                                window,
                                cx,
                            ),
                        )
                    })
                    .scrollable(false)
                    .selectable(true);
                div()
                    .child(
                        div()
                            .debug_selector(|| "reply".into())
                            .w(px(320.))
                            .overflow_x_hidden()
                            .child(view),
                    )
                    .into_any_element()
            })
            .size_full(),
        )
    }
}

fn test_app() -> TestAppContext {
    let app = TestAppContext::single();
    app.update(|cx| {
        gpui_component::init(cx);
        let defaults = include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../dimensions.json"
        ));
        cx.set_global(serde_json::from_str::<desktop_ui::Dimensions>(defaults).unwrap());
    });
    app
}

fn mount<'a>(
    app: &'a mut TestAppContext,
    source: &str,
) -> (Entity<TextViewState>, &'a mut VisualTestContext) {
    let (reply, cx) = app.add_window_view(|_, cx| Reply {
        text: cx.new(|cx| TextViewState::markdown(source, cx).hit_testable(true)),
        rows: ListState::new(2, ListAlignment::Top, px(0.)),
    });
    cx.simulate_accessibility_activation();
    draw(cx);
    let text = reply.read_with(cx, |reply, _| reply.text.clone());
    (text, cx)
}

fn draw(cx: &mut VisualTestContext) {
    cx.run_until_parked();
    cx.update(|window, cx| window.draw(cx).clear(cx));
}

fn caret(
    text: &Entity<TextViewState>,
    offset: usize,
    cx: &mut VisualTestContext,
) -> Bounds<Pixels> {
    text.read_with(cx, |text, _| {
        text.bounds_for_source_offset(offset, CaretAffinity::Downstream)
            .unwrap()
    })
}

fn wheel(cx: &mut VisualTestContext, position: Point<Pixels>, delta: Point<Pixels>) {
    cx.simulate_event(ScrollEvent {
        position,
        delta: ScrollDelta::Pixels(delta),
        ..Default::default()
    });
    draw(cx);
}

fn buttons(cx: &mut VisualTestContext) -> Vec<String> {
    draw(cx);
    cx.update(|window, _| {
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
fn a_sideways_swipe_moves_only_the_wide_fence_under_the_pointer_and_keeps_copy_pinned() {
    let mut app = test_app();
    let code = format!(
        "  let greeting = \"hello {}🌿\";\n  finish();",
        "world ".repeat(32)
    );
    let source = format!(
        "```rust\n{code}\n```\n\n```rust\nlet neighbor = \"{}\";\n```",
        "x".repeat(200)
    );
    let (text, cx) = mount(&mut app, &source);
    let marker = source.find("hello").unwrap();
    let neighbor = source.find("neighbor").unwrap();
    let before = caret(&text, marker, cx);
    let other = caret(&text, neighbor, cx);
    let copy = cx.debug_bounds("copy-0").unwrap();
    let reply = cx.debug_bounds("reply").unwrap();
    let (inset, metrics) = cx.update(|window, cx| {
        (
            rems(0.5).to_pixels(window.rem_size()),
            desktop_ui::dimensions(cx).transcript,
        )
    });
    assert_eq!(copy.right() + inset, reply.right());
    assert_eq!(
        copy.bottom() + inset + px(metrics.code_padding + 1.),
        before.top()
    );
    let next_line = caret(&text, source.find("finish").unwrap(), cx);
    assert_eq!(next_line.top() - before.top(), px(metrics.code_line_height));

    wheel(cx, before.center(), point(px(-40.), px(-8.)));
    let moved = caret(&text, marker, cx);
    assert_eq!(moved.left(), before.left() - px(40.));
    assert_eq!(moved.top(), before.top());
    assert_eq!(caret(&text, neighbor, cx), other);
    assert_eq!(cx.debug_bounds("copy-0").unwrap(), copy);

    cx.simulate_click(copy.center(), Modifiers::none());
    assert_eq!(buttons(cx), ["Copied", "Copy code"]);
    assert_eq!(cx.read_from_clipboard().unwrap().text().unwrap(), code);
}

#[test]
fn a_short_fence_has_no_sideways_travel_from_its_copy_button() {
    let mut app = test_app();
    let source = "```rust\nlet answer = 42;\n```";
    let (text, cx) = mount(&mut app, source);
    let marker = source.find("answer").unwrap();
    let before = caret(&text, marker, cx);

    wheel(cx, before.center(), point(px(-40.), px(0.)));
    assert_eq!(caret(&text, marker, cx), before);
}

#[test]
fn vertical_wheel_over_wide_code_scrolls_the_transcript_without_moving_code_sideways() {
    let mut app = test_app();
    let source = format!("```rust\nlet answer = \"{}\";\n```", "x".repeat(200));
    let (text, cx) = mount(&mut app, &source);
    let marker = source.find("answer").unwrap();
    let before = caret(&text, marker, cx);
    let next_row = cx.debug_bounds("next-row").unwrap();

    wheel(cx, before.center(), point(px(0.), px(-10.)));
    let after = caret(&text, marker, cx);
    assert_eq!(after.left(), before.left());
    assert_eq!(after.top(), before.top() - px(10.));
    assert_eq!(
        cx.debug_bounds("next-row").unwrap().top(),
        next_row.top() - px(10.)
    );
}

#[test]
fn copy_confirms_only_the_clicked_fence_and_a_second_click_restarts_the_timer() {
    let mut app = test_app();
    let block = "```rust\n  hello 🌿\n```";
    let (_, cx) = mount(&mut app, &format!("{block}\n\n{block}"));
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

#[test]
fn revealing_a_distant_code_match_scrolls_it_into_the_visible_column() {
    let mut app = test_app();
    let source = format!(
        "~~~rust\nlet {}needle = 1;\n~~~\n\n~~~rust\nlet neighbor = \"{}\";\n~~~",
        "wide".repeat(30),
        "meadow".repeat(22)
    );
    let (text, cx) = mount(&mut app, &source);
    let marker = source.find("needle").unwrap();
    let neighbor = source.find("neighbor").unwrap();
    let other = caret(&text, neighbor, cx);
    let start = source.find("let").unwrap();
    let head = caret(&text, start, cx);
    let reply = cx.debug_bounds("reply").unwrap();
    assert!(caret(&text, marker, cx).left() >= reply.right());
    text.update(cx, |text, cx| {
        let offset = text.rendered_text().as_str().find("needle").unwrap();
        text.reveal_range(offset..offset + 6, cx).unwrap();
    });
    for _ in 0..4 {
        draw(cx);
    }
    let first = caret(&text, marker, cx);
    let last = caret(&text, marker + 6, cx);
    assert!(
        first.left() >= reply.left() && last.left() <= reply.right(),
        "{first:?} {last:?} {reply:?}"
    );
    assert_eq!(other, caret(&text, neighbor, cx));
    wheel(cx, first.center(), point(px(30.), px(0.)));
    assert!(caret(&text, marker, cx).left() > first.left());
    text.update(cx, |text, cx| {
        let offset = text.rendered_text().as_str().find("let").unwrap();
        text.reveal_range(offset..offset + 3, cx).unwrap();
    });
    for _ in 0..4 {
        draw(cx);
    }
    assert_eq!(head, caret(&text, start, cx));
    assert_eq!(other, caret(&text, neighbor, cx));
}
