use super::extensions;
use crate::quote::{QuotedPrompt, projection};
use gpui::{
    AppContext as _, Context, Entity, IntoElement, Render, TestAppContext, Window, div, prelude::*,
    px,
};
use gpui_base::text::{CaretAffinity, TextView, TextViewState};
use std::sync::{Arc, Mutex};

struct Document {
    text: Entity<TextViewState>,
    clicked: Arc<Mutex<Vec<String>>>,
}

impl Render for Document {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        let clicked = self.clicked.clone();
        desktop_ui::column().child(
            div()
                .w(px(172.))
                .text_size(px(13.))
                .line_height(px(16.))
                .debug_selector(|| "message".into())
                .child(
                    TextView::new(&self.text)
                        .markdown_extensions(extensions())
                        .on_link_click(move |url, _, _, _| {
                            clicked.lock().unwrap().push(url.to_string())
                        })
                        .selectable(true)
                        .scrollable(false),
                ),
        )
    }
}

#[test]
fn a_rendered_badge_keeps_the_display_text_and_the_exact_linked_excerpt() {
    let mut app = TestAppContext::single();
    app.update(gpui_component::init);
    let prefix = "🌿".repeat(80);
    let first = format!(
        r#"<codevisor-quote role="assistant" message="a">{prefix} first</codevisor-quote>"#
    );
    let second = format!(
        r#"<codevisor-quote role="assistant" message="b">{prefix} second</codevisor-quote>"#
    );
    let literal = format!("“{prefix}…”");
    let source = format!("{literal} {first} {second} ![literal](codevisor-quote-badge)");
    let mut spans = vec![];
    let markdown = projection::markdown(&source, |range, _, _| spans.push(range));
    let (document, cx) = app.add_window_view(move |_, cx| Document {
        text: cx.new(|cx| TextViewState::markdown(&markdown, cx).hit_testable(true)),
        clicked: Arc::default(),
    });
    for _ in 0..3 {
        cx.run_until_parked();
        cx.update(|window, cx| window.draw(cx).clear(cx));
    }
    let rendered = document.read_with(cx, |document, cx| document.text.read(cx).rendered_text());
    assert_eq!(
        rendered.as_str().trim_end(),
        QuotedPrompt::displayed(&source)
    );
    assert_eq!(spans.len(), 2);
    for (span, expected) in spans.into_iter().zip([first, second]) {
        let display = rendered.range_for_source(span.clone()).unwrap();
        assert_eq!(&rendered.as_str()[display], literal);
        let copied = QuotedPrompt::mounted(&source, &rendered, span, &literal).unwrap();
        let mut recovered = Vec::new();
        copied.parts(|_, tag| recovered.extend(tag.map(str::to_owned)));
        assert_eq!(recovered, [expected]);
    }
}

#[test]
fn both_the_quote_symbol_and_text_route_to_the_linked_message() {
    let mut app = TestAppContext::single();
    app.update(gpui_component::init);
    let source = r#"<codevisor-quote role="assistant" message="a">Hi</codevisor-quote> <codevisor-quote role="assistant" message="b">Hi</codevisor-quote>"#;
    let mut offsets = vec![];
    let markdown = projection::markdown(source, |range, _, _| offsets.push(range.start));
    let clicked = Arc::<Mutex<Vec<String>>>::default();
    let events = clicked.clone();
    let (document, cx) = app.add_window_view(move |_, cx| Document {
        text: cx.new(|cx| TextViewState::markdown(&markdown, cx).hit_testable(true)),
        clicked: events,
    });
    for _ in 0..3 {
        cx.run_until_parked();
        cx.update(|window, cx| window.draw(cx).clear(cx));
    }
    assert_eq!(offsets.len(), 2);
    for offset in offsets {
        let start = document
            .read_with(cx, |doc, cx| {
                doc.text
                    .read(cx)
                    .bounds_for_source_offset(offset, CaretAffinity::Downstream)
            })
            .unwrap()
            .center();
        for dx in [10., 28.] {
            cx.simulate_click(
                gpui::point(start.x + px(dx), start.y),
                gpui::Modifiers::default(),
            );
            cx.run_until_parked();
        }
    }
    assert_eq!(
        *clicked.lock().unwrap(),
        [
            "codevisor-quote:0",
            "codevisor-quote:0",
            "codevisor-quote:1",
            "codevisor-quote:1"
        ]
    );
}

#[test]
fn an_oversized_quote_is_one_bounded_object_with_selectable_plain_text() {
    let mut app = TestAppContext::single();
    app.update(gpui_component::init);
    let snippet = "W".repeat(80);
    let source =
        format!(r#"<codevisor-quote role="assistant" message="long">{snippet}</codevisor-quote>"#);
    let mut span = 0..0;
    let markdown = projection::markdown(&source, |range, _, _| span = range);
    let (document, cx) = app.add_window_view(move |_, cx| Document {
        text: cx.new(|cx| TextViewState::markdown(&markdown, cx).hit_testable(true)),
        clicked: Arc::default(),
    });
    for _ in 0..3 {
        cx.run_until_parked();
        cx.update(|window, cx| window.draw(cx).clear(cx));
    }
    document.read_with(cx, |doc, cx| {
        let state = doc.text.read(cx);
        let first = state
            .bounds_for_source_offset(span.start, CaretAffinity::Downstream)
            .unwrap();
        let last = state
            .bounds_for_source_offset(span.end, CaretAffinity::Upstream)
            .unwrap();
        assert_eq!(first.top(), last.top());
        let width = last.left() - first.left();
        assert!(width > px(100.) && width <= px(185.), "{width:?}");
    });
    document.update(cx, |doc, cx| {
        doc.text.update(cx, |state, cx| state.select_all(cx))
    });
    cx.run_until_parked();
    document.read_with(cx, |doc, cx| {
        let text = doc.text.read(cx);
        let selected = text.selected_text();
        assert_eq!(selected.trim_end(), format!("“{snippet}”"));
        let range = text.selected_source_range().unwrap();
        let copied =
            QuotedPrompt::mounted(&source, &text.rendered_text(), range, selected.trim_end())
                .unwrap();
        let mut tags = Vec::new();
        copied.parts(|_, tag| tags.extend(tag.map(str::to_owned)));
        assert_eq!(tags, [source]);
    });
}

#[test]
fn inline_quotes_reserve_the_attachment_baseline_only_once_per_line() {
    for (source, height) in [
        ("Text", 16.),
        (
            r#"<codevisor-quote role="assistant" message="a">Hi</codevisor-quote> Reply"#,
            17.,
        ),
        (
            r#"<codevisor-quote role="assistant" message="a">Hi</codevisor-quote> <codevisor-quote role="user" message="b">OK</codevisor-quote>"#,
            17.,
        ),
    ] {
        let mut app = TestAppContext::single();
        app.update(gpui_component::init);
        let markdown = projection::markdown(source, |_, _, _| {});
        let (document, cx) = app.add_window_view(move |_, cx| Document {
            text: cx.new(|cx| TextViewState::markdown(&markdown, cx).hit_testable(true)),
            clicked: Arc::default(),
        });
        for _ in 0..3 {
            cx.run_until_parked();
            cx.update(|window, cx| window.draw(cx).clear(cx));
        }
        let rendered = document.read_with(cx, |doc, cx| {
            doc.text.read(cx).rendered_text().as_str().to_string()
        });
        assert_eq!(
            cx.debug_bounds("message").unwrap().size.height,
            px(height),
            "{source} rendered as {rendered}"
        );
    }
}
