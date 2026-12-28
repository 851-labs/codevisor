use super::*;
use crate::{TranscriptEvent, rows};
use gpui::{Bounds, Focusable, point, px, size};
use std::cell::Cell;

const SESSION: &str = "7267a7f6-83cf-485b-b134-e5c41b88da77";

#[test]
fn chat_find_waits_for_the_real_query_including_a_completed_empty_result() {
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(1)
        .build()
        .unwrap();
    let _guard = runtime.enter();
    for (query, count) in [("SÁVED", 1), ("nothing here", 0)] {
        let mut app = app();
        app.executor().allow_parking();
        let client = worktree();
        let viewport = Cell::new(None);
        let (view, cx) = app.add_window_view(|window, cx| {
            TranscriptPane::new_pending(client.clone(), SESSION.into(), window, cx)
                .with_interactions(cx.focus_handle(), |_, _, _| None, |_, _, _| {})
        });
        let ready = |window: &mut Window, cx: &mut App| {
            view.update(cx, |pane, cx| {
                pane.prepare_find_frame(
                    &client,
                    SESSION,
                    &viewport,
                    window,
                    cx,
                    |field, window, cx| {
                        assert!(field.focus_handle(cx).is_focused(window));
                        assert_eq!(field.read(cx).value().as_ref(), query);
                        Ok(true)
                    },
                )
            })
        };
        cx.update(|window, cx| {
            view.update(cx, |pane, cx| {
                pane.receive(history(SESSION), cx);
                pane.rows = rows::timeline(&pane.history, &pane.disclosure);
                pane.list.reset(pane.rows.len());
                pane.find(window, cx);
            });
            window.refresh();
            window.draw(cx).clear(cx);
            view.update(cx, |pane, cx| {
                for (other, session) in [(worktree(), SESSION), (client.clone(), "other")] {
                    let wrong = pane.prepare_find_frame(
                        &other,
                        session,
                        &viewport,
                        window,
                        cx,
                        |_, _, _| panic!("Input reached the wrong chat"),
                    );
                    assert!(wrong.is_err());
                }
                let entered = pane.prepare_find_frame(
                    &client,
                    SESSION,
                    &viewport,
                    window,
                    cx,
                    |field, window, cx| {
                        field.update(cx, |input, cx| input.replace(query, window, cx));
                        Ok(false)
                    },
                );
                assert!(!entered.unwrap());
            });
        });
        cx.update(|window, cx| assert!(!ready(window, cx).unwrap()));

        let complete = view.condition::<TranscriptEvent>(&cx.cx, |pane, _| {
            pane.search.results.matches_query(query)
        });
        cx.foreground_executor().block_test(complete);
        cx.update(|window, cx| {
            window.refresh();
            window.draw(cx).clear(cx);
            assert_eq!(view.read(cx).search.results.count, count);
            assert!(ready(window, cx).unwrap());
        });
        cx.simulate_resize(size(px(720.), px(480.)));
        cx.update(|window, cx| {
            window.refresh();
            window.draw(cx).clear(cx);
            let pane = view.read(cx);
            let viewport = pane.list.viewport_bounds();
            let upper = pane
                .search
                .results
                .current()
                .and_then(|hit| pane.documents.get(&hit.id, cx))
                .map(|text| text.bounds().bottom())
                .unwrap_or(viewport.top());
            let plate = Bounds::new(
                point(viewport.right() - px(356.), upper + px(12.)),
                size(px(340.), px(36.)),
            )
            .scale(window.scale_factor());
            let gradients: Vec<_> = window
                .painted_quads()
                .iter()
                .filter(|quad| quad.background.as_solid().is_none())
                .map(|quad| quad.bounds)
                .collect();
            assert!(
                gradients.contains(&plate),
                "Expected {plate:?} in {viewport:?} for {query}, got {gradients:?}"
            );
            assert_eq!(ready(window, cx).unwrap(), count == 0);
            window.refresh();
            window.draw(cx).clear(cx);
            assert!(ready(window, cx).unwrap());
            window.blur(cx);
            assert!(ready(window, cx).is_err());
        });
    }
}
