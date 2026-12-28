use super::*;
use crate::{
    api::Item,
    frame::tests::{app, worktree},
    model::{History, Turn},
    rows,
};
use gpui::{App, Window};
use gpui_component::{Theme, ThemeMode};

#[test]
fn a_visible_fence_waits_for_highlighting_and_a_paint_in_the_current_theme() {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .build()
        .unwrap();
    let _guard = runtime.enter();
    let mut app = app();
    app.update(|cx| Theme::change(ThemeMode::Light, None, cx));
    let (view, cx) = app.add_window_view(|window, cx| {
        TranscriptPane::new_pending(worktree(), "chat".into(), window, cx)
    });
    let ready = |cx: &mut App| {
        view.update(cx, |pane, cx| {
            pane.prepare_frame(None, false, 0, cx).unwrap()
        })
    };
    let draw = |window: &mut Window, cx: &mut App| {
        window.refresh();
        window.draw(cx).clear(cx);
    };
    let lock = cx.update(|window, cx| {
        let lock = view.update(cx, |pane, _| {
            let turn = Turn::new(Item {
                id: "answer".into(),
                session_id: "chat".into(),
                role: "assistant".into(),
                text: "Example\n\n~~~Js title\nconst n = 42;\n~~~".into(),
                ..Default::default()
            });
            pane.history = History {
                turns: vec![Arc::new(turn)],
                ..Default::default()
            };
            pane.rows = rows::archive(&pane.history, &pane.disclosure);
            pane.list.reset(pane.rows.len());
            pane.ready = true;
            pane.documents.syntax_lock.clone().try_lock_owned().unwrap()
        });
        draw(window, cx);
        assert!(!ready(cx));
        lock
    });
    cx.run_until_parked();
    cx.update(|_, cx| assert!(!ready(cx)));
    drop(lock);
    cx.run_until_parked();
    cx.update(|window, cx| {
        draw(window, cx);
        assert!(ready(cx));
        let palette = |cx: &App| {
            let doc = view.read(cx).documents.cache.values().next().unwrap();
            let palette = doc.syntax.palette.as_ref().unwrap();
            (palette.blocks.clone(), palette.highlighter.clone())
        };
        let (blocks, light) = palette(cx);
        assert_eq!(blocks[0].snippet.code, "const n = 42;");
        assert!(!blocks[0].spans.as_ref().unwrap().is_empty());
        draw(window, cx);
        assert!(Arc::ptr_eq(&light, &palette(cx).1));
        Theme::change(ThemeMode::Dark, None, cx);
        assert!(!ready(cx));
        draw(window, cx);
        assert!(ready(cx));
        let (reused, dark) = palette(cx);
        assert!(Arc::ptr_eq(&blocks, &reused));
        assert!(!Arc::ptr_eq(&light, &dark));
    });
}
