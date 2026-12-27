use super::{Kind, Line, Row, TranscriptPane, bot_thread::Page};
use anyhow::{Context as _, Result, ensure};
use desktop_core::Client;
use gpui::{Context, EntityId, Window, px};
use std::{cell::OnceCell, sync::Arc};

impl TranscriptPane {
    pub fn prepare_archive_frame(
        &mut self,
        client: &Client,
        session: &str,
        window: &Window,
        cx: &mut Context<Self>,
    ) -> Result<bool> {
        ensure!(
            self.client.is_worktree_preview()
                && self.client.verified_server_id().is_some()
                && self.client.connection_id() == client.connection_id()
                && self.session_id == session
                && self.host.is_none()
                && self.conversation.is_none()
                && self.subagent.is_none()
                && matches!(self.bot_thread, Page::Conversation),
            "Expected the selected worktree archive reader."
        );
        ensure!(
            self.connection.is_none() && self.errors.is_empty(),
            "Could not load the archived conversation."
        );
        if !self.has_snapshot() || !self.pending.is_empty() {
            return Ok(false);
        }
        ensure!(
            self.history.turns.iter().all(|turn| {
                turn.item.session_id.eq_ignore_ascii_case(session)
                    && turn.item.unavailable.is_empty()
            }) && self
                .rows
                .iter()
                .filter_map(Line::message)
                .any(|row| row.kind != Kind::Older),
            "The archived chat has no verified message history to display."
        );
        self.frame_tail_ready(window, cx)
    }

    pub fn prepare_bot_thread_frame(
        &mut self,
        session: &str,
        bot: &str,
        thread: &str,
        reader: &OnceCell<EntityId>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<bool> {
        ensure!(
            self.client.is_worktree_preview()
                && self.client.verified_server_id().is_some()
                && self.session_id == session
                && self.conversation.is_some()
                && self.host.as_ref().is_some_and(|host| host.bot)
                && !self.bot_read_only(),
            "Expected the selected worktree bot transcript."
        );
        ensure!(
            self.connection.is_none() && self.errors.is_empty(),
            "Could not load the bot conversation for --thread."
        );
        if !self.has_snapshot() || !self.pending.is_empty() {
            return Ok(false);
        }
        let id = presented_thread(&self.rows, session, thread)?;
        if let Some(expected) = reader.get() {
            let viewer = self
                .bot_thread
                .viewer()
                .filter(|view| view.entity_id() == *expected)
                .context("The requested bot thread is unavailable or closed.")?;
            return viewer.update(cx, |pane, cx| {
                ensure!(
                    pane.client.connection_id() == self.client.connection_id()
                        && pane.session_id == session,
                    "The requested thread changed worktree or session."
                );
                pane.thread_frame_ready(bot, id, window, cx)
            });
        }

        ensure!(
            matches!(self.bot_thread, Page::Conversation),
            "Another bot thread is already open."
        );
        let id = id.to_owned();
        if !self.focus.is_rendered(window) || !self.prepare_frame(None, false, 0, cx)? {
            return Ok(false);
        }
        self.open_bot_thread(&id, window, cx);
        let viewer = self
            .bot_thread
            .viewer()
            .context("Could not open the requested bot thread.")?;
        ensure!(
            reader.set(viewer.entity_id()).is_ok(),
            "The thread reader changed."
        );
        Ok(false)
    }

    fn thread_frame_ready(
        &mut self,
        bot: &str,
        id: &str,
        window: &Window,
        cx: &mut Context<Self>,
    ) -> Result<bool> {
        ensure!(
            self.connection.is_none() && self.errors.is_empty(),
            "Could not verify the requested bot thread and its messages."
        );
        let server = self
            .client
            .verified_server_id()
            .context("Missing verified worktree.")?;
        if !self
            .bot_thread
            .frame_header_ready(id, bot, &self.session_id, server)?
            || !self.has_snapshot()
            || !self.pending.is_empty()
        {
            return Ok(false);
        }
        let latest = self
            .history
            .turns
            .last()
            .context("The requested bot thread has no messages.")?;
        ensure!(
            self.history
                .turns
                .iter()
                .all(|turn| turn.item.session_id == self.session_id)
                && self.rows.last().and_then(Line::message).is_some_and(|row| {
                    row.kind != Kind::Older && Arc::ptr_eq(&row.turn, latest)
                }),
            "The requested thread history is unavailable."
        );
        self.frame_tail_ready(window, cx)
    }

    fn frame_tail_ready(&mut self, window: &Window, cx: &mut Context<Self>) -> Result<bool> {
        if !self.focus.is_rendered(window) || !self.prepare_frame(None, false, 0, cx)? {
            return Ok(false);
        }
        let viewport = self
            .list
            .viewport_bounds()
            .intersect(&window.visual_viewport_bounds());
        Ok(!viewport.is_empty()
            && self.list.item_count() == self.rows.len()
            && self
                .list
                .bounds_for_item(self.rows.len() - 1)
                .is_some_and(|bounds| viewport.intersects(&bounds)))
    }

    pub fn prepare_frame(
        &mut self,
        worked: Option<&str>,
        tools: bool,
        above_bottom: u16,
        cx: &mut Context<Self>,
    ) -> Result<bool> {
        ensure!(
            self.client.is_worktree_preview(),
            "Expected a worktree preview."
        );
        if !self.has_snapshot() {
            return Ok(false);
        }
        if let Some(item) = worked {
            let header = activity(&self.rows, item)?;
            if matches!(
                header.kind,
                Kind::Header {
                    expanded: false,
                    ..
                }
            ) {
                let id = header.id.clone();
                self.toggle(&id, cx);
                return Ok(false);
            }
            if let Some(request) = header.worked_request() {
                ensure!(
                    !self.errors.contains_key(&request),
                    "Activity could not be loaded."
                );
                self.load(request, cx);
                return Ok(false);
            }
            if tools {
                let mut groups = self
                    .rows
                    .iter()
                    .filter_map(Line::message)
                    .filter(|row| {
                        row.turn.item.id.eq_ignore_ascii_case(item)
                            && matches!(row.kind, Kind::Group { .. })
                    })
                    .peekable();
                ensure!(
                    groups.peek().is_some(),
                    "This activity has no grouped tools."
                );
                if let Some(row) = groups.find(|row| {
                    matches!(
                        row.kind,
                        Kind::Group {
                            expanded: false,
                            ..
                        }
                    )
                }) {
                    let id = row.id.clone();
                    self.toggle(&id, cx);
                    return Ok(false);
                }
            }
        }
        if self.list.viewport_bounds().size.height == px(0.) {
            return Ok(false);
        }
        if above_bottom == 0 {
            if !self.list.is_following_tail() && !self.rows.is_empty() {
                self.follow_latest(cx);
                return Ok(false);
            }
        } else {
            let max = self.list.max_offset_for_scrollbar().y;
            let current = self.list.scroll_px_offset_for_scrollbar().y;
            let delta = adjustment(max.into(), current.into(), above_bottom);
            if delta.abs() > 0.5 {
                self.list.scroll_by(px(delta));
                cx.notify();
                return Ok(false);
            }
        }
        Ok(true)
    }
}

fn presented_thread<'a>(rows: &'a [Line], session: &str, id: &str) -> Result<&'a str> {
    let mut matches = rows.iter().filter_map(Line::message).filter_map(|row| {
        let Kind::Event(marker) = &row.kind else {
            return None;
        };
        marker.thread_id.as_deref().filter(|thread| {
            row.turn.item.session_id.eq_ignore_ascii_case(session)
                && thread.eq_ignore_ascii_case(id)
        })
    });
    let thread = matches
        .next()
        .context("Unknown --thread. Choose a thread in the selected bot's loaded conversation.")?;
    ensure!(
        matches.all(|other| other == thread),
        "Ambiguous --thread in the bot conversation."
    );
    Ok(thread)
}

fn adjustment(max: f32, offset: f32, distance: u16) -> f32 {
    (max - f32::from(distance)).max(0.) + offset
}

fn activity<'a>(rows: &'a [Line], item: &str) -> Result<&'a Row> {
    let mut matches = rows.iter().filter_map(Line::message).filter(|row| {
        row.turn.item.id.eq_ignore_ascii_case(item) && matches!(row.kind, Kind::Header { .. })
    });
    let header = matches
        .next()
        .context("No matching activity in this chat.")?;
    ensure!(matches.next().is_none(), "Ambiguous activity in this chat.");
    ensure!(
        matches!(
            header.kind,
            Kind::Header {
                expandable: true,
                ..
            }
        ),
        "This activity is not expandable."
    );
    Ok(header)
}

#[cfg(test)]
mod tests {
    #[cfg(debug_assertions)]
    mod find;

    use super::*;
    use crate::{
        api::Item,
        feed::Update,
        model::{History, Turn},
    };
    use gpui::{App, TestAppContext};
    use serde_json::json;

    fn worktree() -> Client {
        let client = Client::read_only_worktree(1375, 27, "boot".into()).unwrap();
        let machine = serde_json::from_value(json!({
            "id":"desk", "machineId":"install", "name":"Studio", "version":"1", "platform":"linux"
        }))
        .unwrap();
        client.bind_local(&machine).unwrap();
        client
    }

    fn history(session: &str) -> Update {
        let item = Item {
            id: "prompt".into(),
            session_id: session.into(),
            role: "user".into(),
            text: "Read the saved conversation".into(),
            ..Default::default()
        };
        Update::History(History {
            turns: vec![Arc::new(Turn::new(item))],
            ..Default::default()
        })
    }

    fn app() -> TestAppContext {
        let app = TestAppContext::single();
        app.update(|cx| {
            gpui_component::init(cx);
            let defaults = include_str!("../../../dimensions.json");
            cx.set_global(serde_json::from_str::<desktop_ui::Dimensions>(defaults).unwrap());
        });
        app
    }

    #[test]
    fn archived_frames_wait_for_the_selected_sessions_loaded_and_visible_history() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap();
        let _guard = runtime.enter();
        let mut app = app();
        let session = "7267a7f6-83cf-485b-b134-e5c41b88da77";
        let client = worktree();
        let (view, cx) = app.add_window_view(|window, cx| {
            TranscriptPane::archived(client.clone(), session.into(), window, cx)
        });
        let ready = |client: &Client, session: &str, window: &Window, cx: &mut App| {
            view.update(cx, |pane, cx| {
                pane.prepare_archive_frame(client, session, window, cx)
            })
        };
        cx.update(|window, cx| {
            assert!(!ready(&client, session, window, cx).unwrap());
            for invalid in [Update::History(History::default()), history("other")] {
                view.update(cx, |pane, cx| pane.receive(invalid, cx));
                assert!(ready(&client, session, window, cx).is_err());
            }

            view.update(cx, |pane, cx| pane.receive(history(session), cx));
            assert!(!ready(&client, session, window, cx).unwrap());
            window.refresh();
            window.draw(cx).clear(cx);
            assert!(ready(&client, session, window, cx).unwrap());
            assert!(ready(&worktree(), session, window, cx).is_err());
            assert!(ready(&client, "other", window, cx).is_err());

            view.update(cx, |pane, cx| {
                pane.receive(Update::Connection(Some("offline".into())), cx)
            });
            assert!(ready(&client, session, window, cx).is_err());
        });
    }

    #[test]
    fn reading_distance_is_relative_to_the_latest_measured_bottom() {
        assert_eq!(adjustment(400., -400., 140), -140.);
        assert_eq!(adjustment(400., -260., 140), 0.);
        assert_eq!(adjustment(500., -260., 140), 100.);
        assert_eq!(adjustment(60., -60., 140), -60.);
        assert_eq!(adjustment(0., 0., 140), 0.);
    }
}
