use alacritty_terminal::{
    grid::Scroll,
    index::{Column, Line, Point, Side},
    selection::SelectionType,
    term::{ClipboardType, TermMode, cell::Flags, color::Colors},
    vte::ansi::{Color, CursorShape, Rgb},
};
use gpui::{Bounds, point, px, size};
use serde_json::{Value, json};
use tokio_tungstenite::tungstenite::Message;

use crate::{
    colors::Theme,
    paint::Geometry,
    protocol::{Frame, Latency, Outbound, Outbox, Replay, Size},
    screen::{Effect, Local, Screen, Viewport},
};

const SIZE: Size = Size { cols: 10, rows: 3 };
const THEME: Theme = Theme {
    dark: true,
    foreground: Rgb {
        r: 255,
        g: 255,
        b: 255,
    },
    background: Rgb {
        r: 30,
        g: 30,
        b: 30,
    },
};

pub(super) fn viewport() -> Viewport {
    Viewport {
        size: SIZE,
        cell_width: 7,
        cell_height: 16,
        theme: THEME,
    }
}

fn json_frame(message: &Message) -> Value {
    serde_json::from_str(message.to_text().unwrap()).unwrap()
}

#[test]
fn decodes_binary_headers_without_truncation_and_rejects_unknown_frames() {
    let mut bytes = vec![2];
    let seq = 0x1020_3040_5060_7080u64;
    bytes.extend_from_slice(&seq.to_be_bytes());
    bytes.extend_from_slice(b"\x1b[0m\xc3");
    let Some(Frame::Output {
        seq: actual,
        reset,
        data,
    }) = Frame::decode(Message::binary(bytes))
    else {
        panic!();
    };
    assert_eq!(actual, seq);
    assert!(reset);
    assert_eq!(data.as_ref(), b"\x1b[0m\xc3");
    for bytes in [vec![0; 10], vec![1; 8], vec![3; 9]] {
        assert!(Frame::decode(Message::binary(bytes)).is_none());
    }
}

#[test]
fn reads_json_output_and_protocol_two_controls() {
    let decode = |s: &'static str| Frame::decode(Message::text(s)).unwrap();
    assert!(
        matches!(decode(r#"{"type":"output","seq":7,"data":"abc"}"#), Frame::Output {seq:7, reset:false, data} if data.as_ref() == b"abc")
    );
    assert!(matches!(
        decode(r#"{"type":"ready","seq":0,"protocol":2}"#),
        Frame::Ready
    ));
    assert!(matches!(
        decode(r#"{"type":"ack","seq":0,"clientSeq":4}"#),
        Frame::Ack { client_seq: 4 }
    ));
    assert!(matches!(
        decode(r#"{"type":"size","seq":0,"cols":10,"rows":3}"#),
        Frame::Size(SIZE)
    ));
    assert!(matches!(
        decode(r#"{"type":"exit","seq":8,"exitCode":-1}"#),
        Frame::Exit {
            seq: 8,
            exit_code: Some(-1)
        }
    ));
}

#[test]
fn accepts_batch_sequence_jumps_skips_duplicates_and_always_applies_snapshots() {
    let mut replay = Replay { last: 0, live: 18 };
    assert_eq!(replay.accept(17, false), Some(true));
    assert_eq!(replay.accept(17, false), None);
    assert_eq!(replay.accept(18, false), Some(false));
    assert_eq!(replay.accept(18, true), Some(true));
    assert_eq!(replay.accept(25, true), Some(true));
    assert_eq!(replay.accept(26, false), Some(false));
    assert_eq!(replay.last, 26);
}

#[test]
fn reconnect_keeps_client_identity_retries_only_unacked_then_flushes_input_before_resize() {
    let mut out = Outbox::new(SIZE);
    let initial = out.attach(Some(false)).messages;
    assert_eq!(json_frame(&initial[0])["type"], "resize");
    out.ready();
    let one = out.prepare(Outbound::Input("a".into()), true).unwrap();
    let two = out.prepare(Outbound::Input("b".into()), true).unwrap();
    out.acknowledge(json_frame(&one)["clientSeq"].as_u64().unwrap());
    out.prepare(Outbound::Input("x".repeat(65537).into()), false);
    out.prepare(Outbound::Input("ç".into()), false);
    out.prepare(Outbound::Reply("stale".into()), false);
    out.prepare(Outbound::Resize(Size { cols: 80, rows: 24 }), false);
    let frames = out.attach(Some(false)).messages;
    assert_eq!(frames.len(), 3);
    assert_eq!(frames[0], two);
    let frames: Vec<_> = frames.iter().map(json_frame).collect();
    assert_eq!(frames[1]["data"], "ç");
    assert_eq!(frames[2]["cols"], 80);
    let id = &json_frame(&one)["clientId"];
    assert!(frames.iter().all(|f| &f["clientId"] == id));
    assert_eq!(
        frames
            .iter()
            .map(|f| f["clientSeq"].as_u64().unwrap())
            .collect::<Vec<_>>(),
        [3, 4, 5]
    );
}

#[test]
fn shared_pty_replies_never_claim_size_and_follow_focus_acknowledgements() {
    let mut out = Outbox::new(SIZE);
    let other = Size { cols: 70, rows: 24 };
    out.server_resized(other);
    let reply = |out: &mut Outbox| out.prepare(Outbound::Reply("response".into()), true);
    assert!(reply(&mut out).is_none());
    assert!(out.prepare(Outbound::Focus, false).is_none());
    assert!(matches!(out.ready(), Some(Outbound::Focus)));
    let focus = out.prepare(Outbound::Focus, true).unwrap();
    out.server_resized(other);
    assert_eq!(json_frame(&reply(&mut out).unwrap())["claim"], false);
    out.acknowledge(json_frame(&focus)["clientSeq"].as_u64().unwrap());
    out.server_resized(other);
    assert!(reply(&mut out).is_none());
    out.server_resized(SIZE);
    assert!(reply(&mut out).is_some());
    out.prepare(Outbound::Hide, true);
    assert!(reply(&mut out).is_none());
    assert_eq!(
        json_frame(out.attach(Some(false)).messages.last().unwrap())["type"],
        "hide"
    );
}

#[test]
fn hiding_during_negotiation_releases_the_size_claim_once_v2_is_ready() {
    let mut out = Outbox::new(SIZE);
    let initial = out.attach(Some(false)).messages;
    let resize = json_frame(&initial[0]);
    out.prepare(Outbound::Focus, true);
    assert!(out.prepare(Outbound::Hide, true).is_none());
    let on_ready = out.ready().expect("pending visibility");
    let hide = json_frame(&out.prepare(on_ready, true).unwrap());
    assert_eq!(hide["type"], "hide");
    assert_eq!(hide["clientId"], resize["clientId"]);
    assert_eq!(hide["clientSeq"], 2);
    out.acknowledge(2);
    let reattached = out.attach(Some(false)).messages;
    assert_eq!(reattached.len(), 1);
    assert_eq!(json_frame(&reattached[0])["type"], "hide");
    assert!(out.ready().is_none());
}

#[test]
fn legacy_server_uses_form_feed_and_does_not_resend_unacknowledged_data() {
    let mut out = Outbox::new(SIZE);
    out.attach(Some(false));
    out.legacy_if_unknown();
    assert_eq!(
        json_frame(&out.prepare(Outbound::Clear, true).unwrap())["data"],
        "\x0c"
    );
    assert_eq!(out.attach(Some(false)).messages.len(), 1);
    out.ready();
    assert!(out.prepare(Outbound::Clear, false).is_none());
    let reattached = out.attach(Some(false)).messages;
    assert_eq!(reattached.len(), 1);
    assert_eq!(json_frame(&reattached[0])["type"], "resize");
    assert_eq!(
        json_frame(&out.prepare(Outbound::Clear, true).unwrap())["type"],
        "clear"
    );
}

#[test]
fn heartbeat_keeps_client_sequences_separate_and_smooths_round_trip() {
    let mut latency = Latency::default();
    assert_eq!(
        json_frame(&latency.ping(20.)),
        json!({"type":"ping","t":20.})
    );
    latency.pong(100., 20.);
    latency.pong(540., 500.);
    assert_eq!(
        json_frame(&latency.ping(600.)),
        json!({"type":"ping","t":600.,"srtt":75.})
    );
}

#[test]
fn replay_restores_title_and_modes_but_never_answers_or_changes_clipboard() {
    let mut screen = Screen::new(viewport());
    let bytes = b"\x1b]2;terminal title\x07\x1b[?2004h\x1b[6n\x07\x1b]52;c;YQ==\x07";
    let effects = screen.write(bytes, true, false);
    assert!(matches!(&effects[..], [Effect::Title(s)] if s == "terminal title"));
    assert!(screen.mode().contains(TermMode::BRACKETED_PASTE));
    let effects = screen.write(bytes, false, false);
    assert!(
        effects
            .iter()
            .any(|e| matches!(e, Effect::Reply(s) if s == "\x1b[1;1R"))
    );
    assert!(
        effects
            .iter()
            .any(|e| matches!(e, Effect::Clipboard(ClipboardType::Clipboard, s) if s == "a"))
    );
    assert!(effects.iter().any(|e| matches!(e, Effect::Bell)));
}

#[test]
fn reset_discards_stale_grid_partial_sequences_history_and_selection() {
    let mut screen = Screen::new(viewport());
    screen.write(b"old\r\na\r\nb\r\nc\x1b[?2004h\x1b[1;", true, false);
    screen.local(Local::SelectAll);
    screen.write(b"fresh", true, true);
    let state = screen.snapshot();
    assert!(state.selection.is_none());
    assert!(!state.mode.contains(TermMode::BRACKETED_PASTE));
    screen.local(Local::SelectAll);
    assert_eq!(screen.selected_text().unwrap().trim(), "fresh");
}

#[test]
fn native_grid_preserves_split_utf8_combining_marks_wide_cells_and_attributes() {
    let mut screen = Screen::new(viewport());
    let bytes = "\x1b[1;3;4;38;2;4;5;6;48;5;200m界a\u{301}\x1b[5 q".as_bytes();
    for chunk in bytes.chunks(2) {
        screen.write(chunk, false, false);
    }
    let state = screen.snapshot();
    assert_eq!(state.cursor.shape, CursorShape::Beam);
    assert_eq!(state.cursor.point, Point::new(Line(0), Column(3)));
    let first = &state.cells[0];
    assert_eq!(first.c, '界');
    assert!(
        first
            .flags
            .contains(Flags::BOLD_ITALIC | Flags::UNDERLINE | Flags::WIDE_CHAR)
    );
    assert_eq!(first.fg, Color::Spec(Rgb { r: 4, g: 5, b: 6 }));
    assert_eq!(first.bg, Color::Indexed(200));
    assert!(state.cells[1].flags.contains(Flags::WIDE_CHAR_SPACER));
    assert_eq!(state.cells[2].zerowidth(), Some(&['\u{301}'][..]));
}

#[test]
fn scrollback_selection_uses_display_offset_and_typing_returns_to_live_grid() {
    let mut screen = Screen::new(viewport());
    screen.write(b"one\r\ntwo\r\nthree\r\nfour", false, false);
    screen.local(Local::Scroll(Scroll::Top));
    assert_eq!(screen.snapshot().offset, 1);
    screen.local(Local::Select(
        SelectionType::Simple,
        Point::new(0, Column(0)),
        Side::Left,
    ));
    screen.local(Local::Extend(Point::new(1, Column(2)), Side::Right));
    assert_eq!(screen.selected_text().as_deref(), Some("one\ntwo"));
    screen.local(Local::Follow);
    assert_eq!(screen.snapshot().offset, 0);
    assert!(screen.selected_text().is_none());
}

#[test]
fn resized_terminal_reports_actual_dimensions_and_palette() {
    let mut screen = Screen::new(viewport());
    let mut next = viewport();
    next.size = Size { cols: 90, rows: 30 };
    screen.resize(next);
    let replies = screen.write(b"\x1b[18t\x1b[14t\x1b]11;?\x07", false, false);
    let data: Vec<_> = replies
        .into_iter()
        .filter_map(|effect| {
            if let Effect::Reply(s) = effect {
                Some(s)
            } else {
                None
            }
        })
        .collect();
    assert!(data.contains(&"\x1b[8;30;90t".into()), "{data:?}");
    assert!(data.contains(&"\x1b[4;480;630t".into()), "{data:?}");
    assert!(
        data.iter().any(|s| s.contains("rgb:1e1e/1e1e/1e1e")),
        "{data:?}"
    );
    assert_eq!(screen.snapshot().cells.len(), 2700);
}

#[test]
fn geometry_defers_empty_views_and_only_counts_complete_cells() {
    let mut geometry = Geometry {
        bounds: Bounds::default(),
        width: px(7.),
        height: px(16.),
        font_size: px(11.7),
    };
    assert!(geometry.viewport(THEME).is_none());
    geometry.bounds = Bounds::new(point(px(18.), px(20.)), size(px(561.), px(383.)));
    assert_eq!(
        geometry.viewport(THEME).unwrap().size,
        Size { cols: 80, rows: 23 }
    );
    assert_eq!(
        geometry.rect(1, 2, 2),
        Bounds::new(point(px(25.), px(52.)), size(px(14.), px(16.)))
    );
}

#[test]
fn palette_uses_ghostty_ansi_xterm_cube_gray_ramp_and_osc_overrides() {
    let mut colors = Colors::default();
    for (index, r, g, b) in [
        (1, 204, 102, 102),
        (16, 0, 0, 0),
        (67, 95, 135, 175),
        (231, 255, 255, 255),
        (232, 8, 8, 8),
        (255, 238, 238, 238),
    ] {
        assert_eq!(THEME.indexed(index, &colors), Rgb { r, g, b });
    }
    colors[1] = Some(THEME.background);
    assert_eq!(THEME.indexed(1, &colors), THEME.background);
}

#[test]
fn synchronized_replay_flushes_without_leaking_old_queries_into_live_input() {
    let mut screen = Screen::new(viewport());
    screen.write(b"\x1b[?2026hhello\x1b[6n", true, false);
    assert!(screen.sync_deadline().is_some());
    let effects = screen.write(b"!\x1b[6n", false, false);
    assert!(matches!(effects.as_slice(), [Effect::Reply(s)] if s == "\x1b[1;7R"));
    assert_eq!(screen.snapshot().cells[5].c, '!');
}

#[test]
fn osc_clipboard_read_is_a_request_and_never_replayed() {
    let mut screen = Screen::new(viewport());
    let query = b"\x1b]52;c;?\x07";
    assert!(screen.write(query, true, false).is_empty());
    let effects = screen.write(query, false, false);
    let [Effect::ClipboardRead(ClipboardType::Clipboard, encode)] = effects.as_slice() else {
        panic!()
    };
    assert_eq!(encode("ok"), "\x1b]52;c;b2s=\x07");
}

#[test]
fn alternate_screen_restores_history_and_modes_and_supports_semantic_selection() {
    let mut screen = Screen::new(viewport());
    screen.write(
        b"$ echo a\x1b[?1049h\x1b[?1h\x1b[?1002h\x1b[?1006h\x1b[?25l",
        false,
        false,
    );
    let grid = screen.snapshot();
    assert_eq!(grid.cursor.shape, CursorShape::Hidden);
    assert!(grid.mode.contains(
        TermMode::ALT_SCREEN | TermMode::APP_CURSOR | TermMode::MOUSE_DRAG | TermMode::SGR_MOUSE
    ));
    screen.write(b"\x1b[?1049l", false, false);
    assert!(!screen.mode().contains(TermMode::ALT_SCREEN));
    screen.local(Local::Select(
        SelectionType::Semantic,
        Point::new(0, Column(3)),
        Side::Left,
    ));
    assert_eq!(screen.selected_text().as_deref(), Some("echo"));
}

#[test]
fn block_selection_and_copy_handle_wide_glyphs_in_the_middle_of_a_line() {
    let mut screen = Screen::new(viewport());
    screen.write("ab界cd\r\n012345".as_bytes(), false, false);
    screen.local(Local::Select(
        SelectionType::Block,
        Point::new(0, Column(2)),
        Side::Left,
    ));
    screen.local(Local::Extend(Point::new(1, Column(3)), Side::Right));
    assert_eq!(screen.selected_text().as_deref(), Some("界\n23"));
}
