use super::{EditorRows, pane, slim_bar, slim_field, slim_send};
use crate::{attachment_strip, composer};
use desktop_ui::column;
use gpui::{
    AnyElement, Bounds, Context, Div, Entity, Focusable, KeyDownEvent, KeyUpEvent, Keystroke,
    Modifiers, Pixels, ScrollHandle, Size, TestAppContext, VisualTestContext, Window, div, point,
    prelude::*, px, size,
};
use gpui_component::input::{Enter, InputEvent, TextareaState};
use serde_json::Value;

const PANE_WIDTH: f32 = 286.;

#[test]
fn typing_preserves_the_full_field_and_bottom_aligned_attach_button() {
    let empty = measure("", false);
    let typed = measure("Hello", false);

    assert_eq!(empty.bar, typed.bar);
    assert!(empty.send.is_none());
    assert_eq!(empty.field, typed.field);
    assert_eq!(empty.attach, typed.attach);
    assert_eq!(empty.text, typed.text);
    assert_eq!(typed.attach.size, size(px(36.), px(36.)));
    assert_eq!(typed.attach.bottom(), typed.field.bottom());
    assert_eq!(typed.field.left() - typed.attach.right(), px(10.));
    assert_eq!(typed.field.size, size(px(192.), px(36.)));
    assert_eq!(typed.text.left() - typed.field.left(), px(14.));
    assert_eq!(typed.text.top() - typed.field.top(), px(10.));
    assert_eq!(typed.field.bottom() - typed.text.bottom(), px(10.));

    let send = typed.send.unwrap();
    assert_eq!(send.center().x, typed.attach.center().x);
    assert!(send.bottom() < typed.attach.top());
    assert!(send.right() < typed.field.left());
}

#[test]
fn hovering_from_attach_to_send_never_moves_the_bar_or_editor() {
    for (text, has_chips) in [("Hello", false), ("One\nTwo", false), ("", true)] {
        let mut app = TestAppContext::single();
        let (view, cx) = mount(&mut app, text, has_chips);
        let idle = geometry(&view, cx);
        assert_eq!(idle.bar.top(), idle.field.top());
        assert_eq!(idle.bar.bottom(), idle.field.bottom());
        assert!(!idle.send_painted);
        let send = idle.send.unwrap();
        let gap = point(send.center().x, (send.bottom() + idle.attach.top()) / 2.);
        for target in [idle.attach.center(), gap, send.center()] {
            cx.simulate_mouse_move(target, None, Modifiers::none());
            let hovered = geometry(&view, cx);
            assert_eq!(
                hovered,
                Geometry {
                    send_painted: true,
                    ..idle
                }
            );
        }
        cx.simulate_mouse_move(idle.text.center(), None, Modifiers::none());
        assert_eq!(geometry(&view, cx), idle);
    }
}

#[test]
fn wrapping_uses_the_entire_width_between_the_fourteen_pixel_insets() {
    let full_line = "x".repeat(21);
    for has_chips in [false, true] {
        let fits = measure(&full_line, has_chips);
        let wraps = measure(&format!("{full_line}x"), has_chips);

        assert_eq!(fits.rows, 1);
        assert_eq!(wraps.rows, 2);
        assert_eq!(wraps.field.size.height - fits.field.size.height, px(16.));
        assert_eq!(wraps.field.bottom(), wraps.attach.bottom());
    }
}

#[test]
fn continuation_lines_do_not_repeat_the_first_lines_leading_spaces() {
    let view = measure("  abcdefgh ijklmnopq xxxxxxxxxxxxxxxxxxxxx", false);
    assert_eq!(view.rows, 2);
    assert_eq!(view.text.size.height, px(32.));
}

#[test]
fn attachment_strip_and_text_share_the_full_field_with_or_without_a_message() {
    for (text, height) in [("", 16.), ("One\nTwo", 32.)] {
        let view = measure(text, true);
        let chips = view.chips.unwrap();
        let send = view.send.unwrap();

        assert_eq!(chips.top() - view.field.top(), px(14.));
        assert_eq!(chips.left(), view.text.left());
        assert_eq!(view.field.right() - chips.right(), px(14.));
        assert_eq!(view.text.top() - chips.bottom(), px(10.));
        assert_eq!(view.field.bottom() - view.text.bottom(), px(10.));
        assert_eq!(view.text.size.height, px(height));
        assert_eq!(view.attach.bottom(), view.field.bottom());
        assert!(send.right() < chips.left());
        assert!(send.bottom() < view.attach.top());
    }
}

#[test]
fn long_drafts_stop_growing_at_fourteen_complete_lines() {
    let view = measure(&["line"; 15].join("\n"), false);
    assert_eq!(view.rows, 15);
    assert_eq!(view.text.size.height, px(224.));
    assert_eq!(view.field.size.height, px(244.));
}

#[test]
fn a_short_pane_keeps_the_image_and_last_line_visible_below_the_transcript() {
    let mut app = TestAppContext::single();
    let text = ["line"; 16].join("\n");
    let (view, cx) = mount(&mut app, "", true);
    view.update(cx, |field, cx| {
        field.pane = size(px(420.), px(320.));
        field.tile_size = px(96.);
        cx.notify();
    });
    let empty = geometry(&view, cx);
    cx.update(|window, cx| {
        let editor = view.read(cx).editor.clone();
        composer::set_editor_content(&editor, composer::restore(text.clone()), false, window, cx);
    });
    let small = geometry(&view, cx);
    assert_eq!(small.rows, 16);
    assert_eq!(small.chips.unwrap().size.height, px(96.));
    assert_eq!(small.text.size.height, px(112.));
    assert_eq!(small.field.bottom(), px(304.));
    assert_eq!(small.field.bottom(), empty.field.bottom());
    assert_eq!(small.transcript.bottom(), small.field.top());
    assert!(small.transcript.size.height >= px(48.));

    cx.update(|window, cx| {
        let editor = view.read(cx).editor.clone();
        assert_eq!(editor.read(cx).cursor(), text.len());
        let last = editor.read(cx).row_bounds(15).unwrap();
        assert!(last.top() >= small.text.top());
        assert!(last.bottom() <= small.text.bottom());
        editor.focus_handle(cx).focus(window, cx);
        window.draw(cx).clear(cx);
    });
    cx.simulate_keystrokes("x");
    let edited = geometry(&view, cx);
    cx.update(|_, cx| {
        let editor = view.read(cx).editor.read(cx);
        assert!(editor.value().ends_with("linex"));
        assert!(editor.scroll_offset().y < px(0.));
        let last = editor.row_bounds(15).unwrap();
        assert!(last.top() >= edited.text.top());
        assert!(last.bottom() <= edited.text.bottom());
    });
    view.update(cx, |field, cx| {
        field.pane.height = px(520.);
        cx.notify();
    });
    let large = geometry(&view, cx);
    assert_eq!(large.text.size.height, px(224.));
    assert_eq!(large.field.bottom(), px(504.));
    assert_eq!(large.text.size.width, small.text.size.width);
}

#[test]
fn rewrapping_keeps_the_active_end_of_a_selection_visible_without_forcing_manual_scroll() {
    let mut app = TestAppContext::single();
    let (view, cx) = mount(&mut app, &"x".repeat(420), false);
    let editor = cx.update(|_, cx| view.read(cx).editor.clone());
    editor.update(cx, |editor, cx| {
        editor.set_selected_range_with_direction(230..242, true, cx);
    });
    for (width, height) in [(420., 320.), (245., 160.), (420., 160.)] {
        view.update(cx, |field, cx| {
            field.pane = size(px(width), px(height));
            cx.notify();
        });
        let layout = geometry(&view, cx);
        cx.update(|_, cx| {
            let input = editor.read(cx);
            assert_eq!(input.selected_range(), 230..242);
            assert_eq!(input.cursor(), 230);
            let caret = input.prepaint_caret_geometry().unwrap().cursor_bounds();
            assert!(caret.top() >= layout.text.top());
            assert!(caret.bottom() <= layout.text.bottom());
        });
    }
    editor.update(cx, |editor, cx| editor.set_scroll_y_f64(0., cx));
    geometry(&view, cx);
    cx.update(|_, cx| assert_eq!(editor.read(cx).scroll_offset().y, px(0.)));
}

#[test]
fn the_row_limit_tracks_real_strip_and_panel_heights_in_the_same_pane() {
    let mut app = TestAppContext::single();
    let (view, cx) = mount(&mut app, &["line"; 16].join("\n"), true);
    for (tile, panel, rows) in [
        (56., 0., 10.),
        (96., 0., 7.),
        (96., 32., 5.),
        (96., 160., 1.),
    ] {
        view.update(cx, |field, cx| {
            field.pane = size(px(420.), px(320.));
            field.tile_size = px(tile);
            field.panel_height = px(panel);
            cx.notify();
        });
        let layout = geometry(&view, cx);
        assert_eq!(layout.text.size.height, px(rows * 16.));
        assert!(layout.transcript.size.height >= px(48.));
        assert_eq!(layout.attach.bottom(), px(304.));
        assert!(layout.text.bottom() < layout.attach.bottom());
    }
}

#[test]
fn an_attachment_only_draft_keeps_a_clickable_send_and_the_editor_return_key() {
    let mut app = TestAppContext::single();
    let (view, cx) = mount(&mut app, "", true);
    cx.simulate_accessibility_activation();
    let (tree, send) = cx.update(|window, cx| {
        window.draw(cx).clear(cx);
        let tree: Value = serde_json::from_str(&window.debug_a11y_tree_json().unwrap()).unwrap();
        let send = view.read(cx).send.as_ref().unwrap().bounds();
        (tree, send)
    });
    let button = tree["nodes"]
        .as_object()
        .unwrap()
        .values()
        .map(|node| &node["aria"])
        .find(|aria| aria["role"] == "Button" && aria["label"] == "Send (↩)")
        .unwrap();
    assert!(
        button["on_action"]
            .as_array()
            .unwrap()
            .iter()
            .any(|action| action == "Click")
    );

    cx.simulate_mouse_move(send.center(), None, Modifiers::none());
    assert!(geometry(&view, cx).send_painted);
    cx.simulate_click(send.center(), Modifiers::none());
    cx.update(|window, cx| {
        let field = view.read(cx);
        assert_eq!(field.clicks, 1);
        field.editor.focus_handle(cx).focus(window, cx);
    });
    cx.simulate_keystrokes("enter");
    cx.update(|_, cx| {
        let field = view.read(cx);
        assert_eq!(field.submits, 1);
        assert!(field.editor.read(cx).value().is_empty());
    });
    cx.simulate_keystrokes("shift-enter");
    cx.update(|_, cx| {
        let field = view.read(cx);
        assert_eq!(field.submits, 1);
        assert_eq!(field.editor.read(cx).value().as_ref(), "\n");
    });
}

#[test]
fn a_tab_stop_reveals_send_and_activates_it_with_enter_or_space() {
    let mut app = TestAppContext::single();
    let (view, cx) = mount(&mut app, "", true);
    assert!(!geometry(&view, cx).send_painted);
    cx.update(|window, cx| {
        window.focus_next(cx);
        window.draw(cx).clear(cx);
    });
    for (key, clicks) in [("enter", 1), ("space", 2)] {
        let keystroke = Keystroke::parse(key).unwrap();
        cx.simulate_event(KeyDownEvent {
            keystroke: keystroke.clone(),
            is_held: false,
            prefer_character_input: false,
        });
        cx.simulate_event(KeyUpEvent { keystroke });
        assert!(geometry(&view, cx).send_painted);
        cx.update(|_, cx| assert_eq!(view.read(cx).clicks, clicks));
    }
}

#[test]
fn a_picker_can_capture_return_before_the_editor_submits() {
    let mut app = TestAppContext::single();
    let (view, cx) = mount(&mut app, "/model", false);
    view.update(cx, |field, cx| {
        field.capture_return = true;
        cx.notify();
    });
    cx.update(|window, cx| {
        view.read(cx).editor.focus_handle(cx).focus(window, cx);
        window.draw(cx).clear(cx);
    });
    cx.simulate_keystrokes("enter");
    cx.update(|_, cx| {
        let field = view.read(cx);
        assert!(!field.capture_return);
        assert_eq!(field.submits, 0);
        assert_eq!(field.editor.read(cx).value().as_ref(), "/model");
    });
    cx.simulate_keystrokes("enter");
    cx.update(|_, cx| {
        let field = view.read(cx);
        assert_eq!(field.submits, 1);
        assert_eq!(field.editor.read(cx).value().as_ref(), "/model");
    });
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Geometry {
    transcript: Bounds<Pixels>,
    bar: Bounds<Pixels>,
    attach: Bounds<Pixels>,
    field: Bounds<Pixels>,
    text: Bounds<Pixels>,
    rows: usize,
    send: Option<Bounds<Pixels>>,
    send_painted: bool,
    chips: Option<Bounds<Pixels>>,
}

fn measure(text: &str, has_chips: bool) -> Geometry {
    let mut app = TestAppContext::single();
    let (view, cx) = mount(&mut app, text, has_chips);
    geometry(&view, cx)
}

fn geometry(view: &Entity<Field>, cx: &mut VisualTestContext) -> Geometry {
    cx.update(|window, cx| {
        window.draw(cx).clear(cx);
        if window.simulate_next_frame(cx) > 0 {
            window.draw(cx).clear(cx);
        }
        let view = view.read(cx);
        let editor = view.editor.read(cx);
        let send = view.send.as_ref().map(ScrollHandle::bounds);
        let send_painted = send.is_some_and(|bounds| {
            let bounds = bounds.scale(window.scale_factor());
            window
                .painted_quads()
                .iter()
                .any(|quad| quad.bounds == bounds)
        });
        Geometry {
            transcript: view.transcript.bounds(),
            bar: view.bar.bounds(),
            attach: view.attach.bounds(),
            field: view.surface.bounds(),
            text: editor.text_bounds().unwrap(),
            rows: editor.display_map().wrap_row_count(),
            send,
            send_painted,
            chips: view.chips.as_ref().map(ScrollHandle::bounds),
        }
    })
}

fn mount<'a>(
    app: &'a mut TestAppContext,
    text: &str,
    has_chips: bool,
) -> (Entity<Field>, &'a mut VisualTestContext) {
    app.update(|cx| {
        gpui_component::init(cx);
        let defaults = include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../dimensions.json"
        ));
        cx.set_global(serde_json::from_str::<desktop_ui::Dimensions>(defaults).unwrap());
    });
    app.add_window_view(|window, cx| {
        let has_draft = !text.is_empty() || has_chips;
        let editor = composer::new_editor(window, cx);
        editor.update(cx, |editor, cx| {
            editor.set_placeholder("Message", window, cx);
            editor.set_value(text.to_owned(), window, cx);
        });
        cx.subscribe(&editor, |field: &mut Field, _, event: &InputEvent, _| {
            if matches!(event, InputEvent::PressEnter { shift: false, .. }) {
                field.submits += 1;
            }
        })
        .detach();
        Field {
            editor,
            pane: size(px(PANE_WIDTH), px(500.)),
            tile_size: px(56.),
            panel_height: px(0.),
            transcript: ScrollHandle::new(),
            bar: ScrollHandle::new(),
            attach: ScrollHandle::new(),
            surface: ScrollHandle::new(),
            send: has_draft.then(ScrollHandle::new),
            chips: has_chips.then(ScrollHandle::new),
            clicks: 0,
            submits: 0,
            capture_return: false,
        }
    })
}

struct Field {
    editor: Entity<TextareaState>,
    pane: Size<Pixels>,
    tile_size: Pixels,
    panel_height: Pixels,
    transcript: ScrollHandle,
    bar: ScrollHandle,
    attach: ScrollHandle,
    surface: ScrollHandle,
    send: Option<ScrollHandle>,
    chips: Option<ScrollHandle>,
    clicks: usize,
    submits: usize,
    capture_return: bool,
}

impl Render for Field {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let rows = EditorRows::new(&self.editor, window, cx);
        let transcript = column().w_full().min_h_0().flex_1().child(
            div()
                .size_full()
                .id("transcript")
                .track_scroll(&self.transcript),
        );
        let chips = self.chips.as_ref().map(|chips| {
            let tiles = (0..3).map(|_| div().flex_none().size(self.tile_size));
            attachment_strip(chips).children(tiles).into_any_element()
        });
        let panels = if self.panel_height > px(0.) {
            vec![div().h(self.panel_height).flex_none().into_any_element()]
        } else {
            Vec::new()
        };
        column()
            .w(self.pane.width)
            .h(self.pane.height)
            .overflow_hidden()
            .capture_action(cx.listener(|field, _: &Enter, _, cx| {
                if field.capture_return {
                    field.capture_return = false;
                    cx.stop_propagation();
                }
            }))
            .child(pane(
                transcript,
                panels,
                chips,
                rows,
                cx.processor(Self::bar),
            ))
    }
}

impl Field {
    fn bar(&mut self, chips: Option<AnyElement>, _: &mut Window, cx: &mut Context<Self>) -> Div {
        let editor = composer::editor(&self.editor, cx);
        let input = composer::editor_stack()
            .children(chips)
            .child(composer::editor_box(div(), &self.editor, editor, true));
        let actions = self.send.as_ref().map(|send| {
            slim_send(true, cx.listener(|view, _, _, _| view.clicks += 1), cx)
                .track_scroll(send)
                .into_any_element()
        });
        let field = slim_field(input, self.chips.is_some(), cx)
            .id("slim-field")
            .track_scroll(&self.surface);
        let attach = composer::AttachButton::new(cx, false, |_, _, _| {}, |_, _, _, _| {})
            .track_scroll(&self.attach);
        column().flex_none().child(
            slim_bar(attach, field, actions, cx)
                .id("slim-bar")
                .track_scroll(&self.bar),
        )
    }
}
