use super::*;
use desktop_syntax::Span;
use gpui::{FontStyle, FontWeight, HighlightStyle, TextStyle, px, rgb, size};
use gpui_component::input::TextDecoration;
use std::{
    ops::Range,
    pin::pin,
    task::{Context as TaskContext, Poll, Waker},
};

fn span(range: Range<usize>, light: u32, dark: u32) -> Span {
    Span { range, light, dark }
}

fn native(spans: Vec<Span>) -> Highlights {
    Highlights {
        spans: Some(spans),
        captions: vec![],
    }
}

#[test]
fn only_markdown_sources_with_possible_labels_need_work_on_the_ui_thread() {
    let link = Rope::from("[see](file.txt)");
    for name in ["draft.MD", "draft.markdown", "draft.mdx"] {
        assert_eq!(plan(name, &link, false), Scan::Now);
    }
    assert_eq!(plan("draft.txt", &link, false), Scan::Skip);
    assert_eq!(
        plan("draft.md", &Rope::from("plain".repeat(4_000)), false),
        Scan::Skip
    );
    let late = Rope::from(format!("{} [appendix](#last)", "前".repeat(4_000)));
    assert_eq!(
        plan("draft.md", &late, false),
        Scan::Background {
            native: false,
            captions: true
        }
    );
}

#[test]
fn the_markdown_pass_has_separate_byte_budgets_for_small_and_large_files() {
    let scan = |size| {
        plan(
            "file.md",
            &Rope::from(format!("[{}", "x".repeat(size - 1))),
            false,
        )
    };
    let background = Scan::Background {
        native: false,
        captions: true,
    };
    assert_eq!(scan(INLINE_LIMIT), Scan::Now);
    assert_eq!(scan(INLINE_LIMIT + 1), background);
    assert_eq!(scan(PARSE_LIMIT), background);
    assert_eq!(scan(PARSE_LIMIT + 1), Scan::Skip);
}

#[test]
fn native_parsing_stays_off_the_ui_thread_and_tracks_file_growth_and_shrinkage_in_bytes() {
    let scan = |text: &Rope| plan("source.rs", text, true);
    let native = Scan::Background {
        native: true,
        captions: false,
    };
    assert_eq!(scan(&Rope::from("fn f() {}")), native);
    let mut text = Rope::from("λ".repeat(256 * 1024));
    assert_eq!(scan(&text), native);
    text.insert(text.len(), "x");
    assert_eq!(scan(&text), Scan::Skip);
    text.remove(0..2);
    assert_eq!(scan(&text), native);
    assert_eq!(plan("source.rs", &text, false), Scan::Skip);
}

#[test]
fn each_theme_uses_its_own_absolute_utf8_ranges_and_ink() {
    let source = "α\r\n雪🐈X";
    let highlights = native(vec![
        span(0..2, 0, 0x0100_0000),
        span(4..7, 0x0712_3456, 0x0200_0000),
        span(7..11, 0x0712_3456, 0x0400_0000),
        span(11..12, 0, 0),
    ]);
    let bytes = Some(source.len());
    let light = highlights.tokens(bytes, false, gpui::black());
    assert_eq!(light.len(), 1);
    assert_eq!(&source[light[0].range.clone()], "雪🐈");
    let run = TextStyle::default()
        .highlight(light[0].style)
        .to_run(light[0].range.len());
    assert_eq!(run.len, 7);
    assert_eq!(run.color, gpui::Hsla::from(rgb(0x123456)));
    assert_eq!(run.font.weight, FontWeight::BOLD);
    assert_eq!(run.font.style, FontStyle::Italic);
    assert_eq!(run.background_color, None);

    let dark = highlights.tokens(bytes, true, gpui::white());
    assert_eq!(
        dark,
        [
            TextDecoration::new(0..2, HighlightStyle::color(gpui::black())),
            TextDecoration::new(4..7, FontWeight::BOLD.into()),
            TextDecoration::new(7..11, FontStyle::Italic.into()),
        ]
    );
}

#[test]
fn native_defaults_replace_syntect_colors_and_fonts_without_overwriting_backgrounds() {
    let foreground = gpui::blue().opacity(0.75);
    let bytes = Some(9);
    let defaults = paint::defaults(bytes, foreground);
    assert_eq!(defaults.len(), 1);
    assert_eq!(defaults[0].range, 0..9);
    let underlying = HighlightStyle {
        color: Some(gpui::red()),
        font_weight: Some(FontWeight::BOLD),
        font_style: Some(FontStyle::Italic),
        background_color: Some(gpui::green()),
        ..Default::default()
    };
    let tokens = native(vec![
        span(1..3, 0x01ff_ffff, 0),
        span(3..5, 0x0200_0000, 0),
        span(5..7, 0, 0),
        span(7..8, 0x0400_0000, 0),
    ])
    .tokens(bytes, false, foreground);
    let render = |at| {
        let mut style = underlying.highlight(defaults[0].style);
        if let Some(token) = tokens.iter().find(|d| d.range.contains(&at)) {
            style = style.highlight(token.style);
        }
        TextStyle::default().highlight(style).to_run(1)
    };
    for at in [0, 2, 5, 8] {
        let run = render(at);
        let expected = if at == 2 { gpui::white() } else { foreground };
        assert_eq!(run.color, expected);
        assert_eq!(run.font.weight, FontWeight::NORMAL);
        assert_eq!(run.font.style, FontStyle::Normal);
        assert_eq!(run.background_color, Some(gpui::green()));
    }
    let bold = render(4);
    assert_eq!(bold.color, foreground);
    assert_eq!(bold.font.weight, FontWeight::BOLD);
    assert_eq!(bold.font.style, FontStyle::Normal);
    let italic = render(7);
    assert_eq!(italic.font.weight, FontWeight::NORMAL);
    assert_eq!(italic.font.style, FontStyle::Italic);
}

#[test]
fn markdown_captions_keep_their_own_theme_style_and_skip_the_destination() {
    let request = Request {
        name: "draft.md".into(),
        revision: 1,
        text: Rope::from("🐈 [雪](雪)"),
        native: false,
        captions: true,
    };
    assert_eq!(
        plan(&request.name, &request.text, true),
        Scan::Background {
            native: true,
            captions: true
        }
    );
    let result = request.run();
    let link = HighlightStyle::color(gpui::blue());
    assert_eq!(result.labels(Some(link)), [TextDecoration::new(6..9, link)]);
    assert!(result.labels(None).is_empty());
    assert!(result.tokens(None, true, gpui::white()).is_empty());
}

fn request() -> Arc<Request> {
    Arc::new(Request {
        revision: 42,
        name: "draft.md".into(),
        text: Rope::from("猫"),
        native: true,
        captions: false,
    })
}

fn scanning(request: &Arc<Request>) -> Syntax {
    Syntax {
        progress: Progress::Scanning {
            request: request.clone(),
            _task: Task::ready(()),
        },
        ..Default::default()
    }
}

fn queue_scan(syntax: &mut Syntax, revision: u64) -> PendingScan {
    let request = Request {
        revision,
        name: "draft.md".into(),
        text: Rope::from(format!(
            "{} [{revision}](file.md)",
            "x".repeat(INLINE_LIMIT)
        )),
        native: false,
        captions: true,
    };
    let mut pending = None;
    syntax.queue(request, |scan| {
        pending = Some(scan);
        Task::ready(())
    });
    pending.unwrap()
}

fn poll_once<F: Future>(future: F) -> Poll<F::Output> {
    pin!(future).poll(&mut TaskContext::from_waker(Waker::noop()))
}

fn finish<F: Future>(future: F) -> F::Output {
    let Poll::Ready(output) = poll_once(future) else {
        panic!("scan was unexpectedly blocked");
    };
    output
}

#[test]
fn only_the_latest_waiting_revision_can_run_after_the_active_scan() {
    let mut syntax = Syntax::default();
    let first = finish(queue_scan(&mut syntax, 1).acquire()).unwrap();
    let mut middle = pin!(queue_scan(&mut syntax, 2).acquire());
    assert!(poll_once(middle.as_mut()).is_pending());
    let mut latest = pin!(queue_scan(&mut syntax, 3).acquire());
    assert!(poll_once(latest.as_mut()).is_pending());

    let (request, _) = finish(first);
    assert_eq!(request.revision, 1);
    assert!(finish(middle).is_none());
    let (request, result) = finish(finish(latest).unwrap());
    assert_eq!(request.revision, 3);
    assert!(!result.captions.is_empty());
}

#[test]
fn closing_or_falling_back_to_plain_text_cancels_a_waiting_scan() {
    for close in [true, false] {
        let mut syntax = Syntax::default();
        let first = finish(queue_scan(&mut syntax, 1).acquire()).unwrap();
        let mut waiting = pin!(queue_scan(&mut syntax, 2).acquire());
        assert!(poll_once(waiting.as_mut()).is_pending());

        if close {
            drop(syntax);
        } else {
            syntax.install(Highlights::default());
        }
        drop(first);
        assert!(finish(waiting).is_none());
    }
}

#[test]
fn stale_completions_neither_release_the_active_frame_nor_replace_the_winner() {
    let viewport = size(px(720.), px(560.));
    let old = request();
    let active = request();
    let mut syntax = scanning(&active);
    let newer = Rope::from("犬");
    for (job, revision, name, text) in [
        (&old, 42, "draft.md", &active.text),
        (&active, 43, "draft.md", &active.text),
        (&active, 42, "other.md", &active.text),
        (&active, 42, "draft.md", &newer),
    ] {
        assert!(!syntax.complete(job, revision, name, text, Highlights::default()));
        syntax.rendered(viewport);
        assert!(!syntax.ready(viewport));
    }

    let result = native(vec![span(0..3, 0x0200_0000, 0)]);
    assert!(syntax.complete(&active, 42, "draft.md", &active.text, result));
    assert!(!syntax.ready(viewport));
    syntax.rendered(viewport);
    assert!(syntax.ready(viewport));
    assert!(!syntax.complete(&old, 42, "draft.md", &old.text, Highlights::default()));
    assert!(syntax.ready(viewport));
    assert_eq!(
        syntax.highlights.tokens(Some(3), false, gpui::black()),
        [TextDecoration::new(0..3, FontWeight::BOLD.into())]
    );
}

#[test]
fn fallback_cancels_pending_work_but_an_empty_success_still_masks_syntect() {
    let job = request();
    let mut syntax = scanning(&job);
    syntax.install(Highlights::default());
    assert!(!syntax.complete(&job, 42, "draft.md", &job.text, native(vec![])));
    assert!(!syntax.native());
    assert!(paint::defaults(None, gpui::black()).is_empty());

    syntax.install(native(vec![]));
    assert!(syntax.native());
}

#[test]
fn a_resize_or_theme_change_needs_a_new_source_render_but_no_new_parse() {
    let wide = size(px(920.), px(560.));
    let narrow = size(px(420.), px(560.));
    let mut syntax = Syntax::default();
    syntax.install(native(vec![span(0..3, 0x0100_0000, 0x01ff_ffff)]));
    syntax.rendered(wide);
    assert!(syntax.ready(wide));
    assert!(!syntax.ready(narrow));
    syntax.rendered(narrow);
    assert!(syntax.ready(narrow));
    assert!(!syntax.ready(wide));
    syntax.invalidate_render();
    assert!(!syntax.ready(narrow));
    syntax.rendered(narrow);
    assert!(syntax.ready(narrow));
    assert_eq!(
        syntax.highlights.tokens(Some(3), true, gpui::black()),
        [TextDecoration::new(
            0..3,
            HighlightStyle::color(gpui::white())
        )]
    );
}
