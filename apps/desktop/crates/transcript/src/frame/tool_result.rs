use super::{Client, Context, EntityId, Kind, Line, OnceCell, Page, Row, TranscriptPane, activity};
use crate::{
    api::Resource,
    feed::Request,
    model::{Key, Turn},
};
use anyhow::{Context as _, Result, ensure};
use serde::Deserialize;
use serde_json::Value;
use std::sync::Arc;

#[derive(Clone)]
pub struct FrameToolResult {
    index: usize,
    target: OnceCell<Target>,
}

#[derive(Clone, PartialEq)]
struct Target {
    reader: EntityId,
    sequence: u64,
    revision: u64,
    request: Request,
}

impl FrameToolResult {
    pub fn new(position: u8) -> Result<Self> {
        ensure!(
            (1..=64).contains(&position),
            "Invalid --tool-result position."
        );
        Ok(Self {
            index: usize::from(position - 1),
            target: OnceCell::new(),
        })
    }

    fn select<'a>(&self, rows: &'a [Line], turn: &Arc<Turn>) -> Result<&'a Row> {
        let mut grouped = false;
        let mut children = rows.iter().filter_map(Line::message).filter(|row| {
            if !Arc::ptr_eq(&row.turn, turn) {
                return false;
            }
            if row.depth == 0 {
                grouped = matches!(row.kind, Kind::Group { expanded: true, .. });
                return false;
            }
            grouped
                && row.depth == 1
                && row.tool().is_some()
                && matches!(&row.kind, Kind::Block(key) if key.1.starts_with("tool:"))
        });
        let row = children
            .nth(self.index)
            .context("No grouped tool at --tool-result.")?;
        ensure!(
            rows.iter().filter(|line| line.id() == row.id).count() == 1,
            "Ambiguous grouped tool."
        );
        Ok(row)
    }
}

impl TranscriptPane {
    pub fn prepare_tool_result_frame(
        &mut self,
        client: &Client,
        session: &str,
        item: &str,
        result: &FrameToolResult,
        above_bottom: u16,
        cx: &mut Context<Self>,
    ) -> Result<bool> {
        ensure!(
            self.client.is_worktree_preview()
                && self.client.verified_server_id().is_some()
                && self.client.connection_id() == client.connection_id()
                && self.session_id == session
                && self.host.as_ref().is_some_and(|host| !host.bot)
                && self.conversation.is_none()
                && self.subagent.is_none()
                && matches!(self.bot_thread, Page::Conversation)
                && !self.plugin_obscured(),
            "Expected the selected worktree chat transcript."
        );
        ensure!(
            self.connection.is_none(),
            "Could not load the selected chat history."
        );
        if !self.has_snapshot() {
            return Ok(false);
        }
        let turn = self.frame_turn(item)?;
        if result.target.get().is_none() && !self.frame_activity_ready(item, true, cx)? {
            return Ok(false);
        }
        if !self.frame_result_ready(result, &turn, cx)? {
            return Ok(false);
        }
        self.prepare_frame(None, false, above_bottom, cx)
    }

    fn frame_turn(&self, item: &str) -> Result<Arc<Turn>> {
        let mut matches = self
            .history
            .turns
            .iter()
            .filter(|turn| turn.item.id.eq_ignore_ascii_case(item));
        let turn = matches.next().context("Missing --worked turn.")?;
        let header = activity(&self.rows, item)?;
        ensure!(
            matches.next().is_none()
                && turn.item.role == "assistant"
                && turn.item.unavailable.is_empty()
                && turn.mirrored_agents.is_none()
                && Arc::ptr_eq(turn, &header.turn)
                && self
                    .history
                    .turns
                    .iter()
                    .all(|turn| turn.item.session_id.eq_ignore_ascii_case(&self.session_id)),
            "Could not verify the selected activity in this chat."
        );
        Ok(turn.clone())
    }

    fn frame_result_ready(
        &mut self,
        result: &FrameToolResult,
        turn: &Arc<Turn>,
        cx: &mut Context<Self>,
    ) -> Result<bool> {
        let row = result.select(&self.rows, turn)?;
        let Kind::Block(key) = &row.kind else {
            anyhow::bail!("Missing grouped tool entry.");
        };
        let tool = row.tool().context("Missing grouped tool.")?;
        let block = &turn.blocks[key];
        ensure!(
            block.parent.is_none()
                && !tool.id.trim().is_empty()
                && key.1.strip_prefix("tool:") == Some(tool.id.as_str())
                && !turn.agent(tool)
                && tool.kind != "image_generation",
            "Could not verify the grouped tool."
        );
        let target = Target {
            reader: cx.entity_id(),
            sequence: turn.item.sequence,
            revision: turn.item.revision,
            request: Request::Tool(turn.item.id.clone(), key.clone(), block.revision),
        };
        let first = result.target.get().is_none();
        let selected = result.target.get_or_init(|| target.clone());
        ensure!(
            selected == &target,
            "The selected tool changed during rendering."
        );
        ensure!(
            !self.errors.contains_key(&target.request),
            "Could not load the selected tool result."
        );
        if self.pending.contains(&target.request) {
            return Ok(false);
        }
        if let Some(source) = &tool.deferred {
            ensure!(
                first && valid_body(source, &turn.item.id, key, block.revision),
                "Could not verify the selected tool body."
            );
            let request = row
                .tool_request()
                .filter(|request| *request == target.request)
                .context("Missing selected tool body request.")?;
            self.load(request, cx);
            return Ok(false);
        }

        ensure!(
            !tool.parts.is_empty(),
            "The selected tool has no inline details."
        );
        if self.disclosure.tool_state(row, tool) == Some(true) {
            return Ok(true);
        }
        let id = row.id.clone();
        self.toggle(&id, cx);
        Ok(false)
    }
}

fn valid_body(source: &Value, item: &str, key: &Key, revision: u64) -> bool {
    let resource = &source["detailResource"];
    Resource::deserialize(resource).is_ok_and(|r| r.item_id == item && r.entry_key == key.1)
        && source.get("chatItemId").is_none_or(|id| id == item)
        && source
            .get("statePosition")
            .is_none_or(|p| p.as_u64() == Some(key.0))
        && source
            .get("stateRevision")
            .is_none_or(|r| r.as_u64() == Some(revision))
        && resource["fields"].as_array().is_some_and(|fields| {
            !fields.is_empty()
                && fields.iter().all(|field| {
                    matches!(field["encoding"].as_str(), Some("text" | "json"))
                        && field["name"]
                            .as_str()
                            .is_some_and(|name| !name.trim().is_empty())
                        && field["revision"]
                            .as_u64()
                            .is_some_and(|value| value <= revision)
                        && field["sizeBytes"] != 0
                        && field["pageCount"] != 0
                })
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        api::Item, feed::Update, frame::tests::chat, model::History, tests::patch, tool::Tool,
    };
    use serde_json::json;

    fn call(id: &str) -> Value {
        json!({"sessionUpdate":"tool_call", "toolCallId":id, "kind":"other",
            "status":"completed", "rawOutput":"details"})
    }

    fn deferred(id: &str) -> Value {
        let mut entry = call(id);
        entry["rawOutput"] = json!("preview");
        entry["detailResource"] = json!({
            "itemId":"turn", "entryKey":format!("tool:{id}"),
            "fields":[{"name":"rawOutput","revision":1,"encoding":"text","sizeBytes":20000}]
        });
        entry
    }

    fn turn(id: &str, entries: &[Value]) -> Turn {
        let mut turn = Turn::new(Item {
            id: id.into(),
            session_id: "chat".into(),
            role: "assistant".into(),
            ..Default::default()
        });
        for (index, entry) in entries.iter().enumerate() {
            turn.live(index as u64 + 1, entry).unwrap();
        }
        turn
    }

    fn install(pane: &mut TranscriptPane, turns: Vec<Turn>, cx: &mut Context<TranscriptPane>) {
        pane.receive(
            Update::History(History {
                turns: turns.into_iter().map(Arc::new).collect(),
                ..Default::default()
            }),
            cx,
        );
    }

    fn prepare(
        pane: &mut TranscriptPane,
        result: &FrameToolResult,
        cx: &mut Context<TranscriptPane>,
    ) -> Result<bool> {
        let client = pane.client.clone();
        pane.prepare_tool_result_frame(&client, "chat", "turn", result, 140, cx)
    }

    fn opened(pane: &TranscriptPane) -> Vec<&str> {
        pane.rows
            .iter()
            .filter_map(Line::message)
            .filter_map(|row| {
                let tool = row.tool()?;
                (row.depth == 1 && pane.disclosure.tool_state(row, tool) == Some(true))
                    .then_some(tool.id.as_str())
            })
            .collect()
    }

    #[test]
    fn positions_span_visible_groups_without_skipping_empty_calls_or_entering_agents() {
        chat(|pane, cx, requests| {
            let mut empty = call("empty");
            empty["rawOutput"] = Value::Null;
            let mut nested = call("nested");
            nested["parentToolCallId"] = json!("agent");
            let mut image = call("image");
            image["kind"] = json!("image_generation");
            let plan = json!({
                "sessionUpdate":"question_resolved","questionId":"plan","outcome":"answered",
                "questions":[{"id":"exit_plan_mode","question":"Approve?","options":[]}],
                "answers":{"exit_plan_mode":{"answers":["Keep planning"]}}
            });
            let note = |index| patch(&format!("note{index}"), index, "step", 0, 4);
            let selected = turn(
                "turn",
                &[
                    call("hidden"),
                    call("earlier"),
                    note(3),
                    empty,
                    call("second"),
                    note(6),
                    call("single"),
                    call("agent"),
                    nested,
                    note(10),
                    plan,
                    call("third"),
                    call("fourth"),
                    image,
                    note(15),
                ],
            );
            let other = turn("other", &[call("first"), call("other")]);
            install(pane, vec![other, selected], cx);
            pane.toggle("other:planning", cx);
            pane.toggle("other:group:tool:first", cx);
            assert!(!pane.prepare_frame(Some("turn"), true, 0, cx).unwrap());
            pane.toggle("turn:entry:tool:agent", cx);
            assert!(!pane.prepare_frame(Some("turn"), true, 0, cx).unwrap());
            assert!(pane.rows.iter().filter_map(Line::message).any(|row| {
                row.depth == 1 && row.tool().is_some_and(|tool| tool.id == "question:plan")
            }));
            assert!(
                pane.rows
                    .iter()
                    .any(|line| line.id() == "turn:entry:tool:nested")
            );
            assert!(
                !pane
                    .rows
                    .iter()
                    .any(|line| line.id() == "turn:entry:tool:hidden")
            );
            assert!(opened(pane).is_empty());
            for position in [1, 5] {
                let result = FrameToolResult::new(position).unwrap();
                assert!(prepare(pane, &result, cx).is_err());
            }
            let fourth = FrameToolResult::new(4).unwrap();
            assert!(!prepare(pane, &fourth, cx).unwrap());
            assert_eq!(opened(pane), ["fourth"]);
            prepare(pane, &fourth, cx).unwrap();
            assert_eq!(opened(pane), ["fourth"]);
            assert!(requests.is_empty());
        });
    }

    fn grouped(pane: &mut TranscriptPane, selected: Value, cx: &mut Context<TranscriptPane>) {
        install(pane, vec![turn("turn", &[deferred("first"), selected])], cx);
        assert!(!pane.prepare_frame(Some("turn"), true, 0, cx).unwrap());
        assert!(!pane.prepare_frame(Some("turn"), true, 0, cx).unwrap());
    }

    #[test]
    fn only_the_selected_body_is_requested_and_both_history_and_completion_are_required() {
        let result = FrameToolResult::new(2).unwrap();
        crate::frame::tests::chat_with_frame(
            |pane, cx, requests| {
                grouped(pane, deferred("second"), cx);
                assert!(!prepare(pane, &result, cx).unwrap());
                let key = (2, "tool:second".to_owned());
                let request = requests.try_recv().unwrap();
                assert_eq!(request, Request::Tool("turn".into(), key.clone(), 2));
                assert!(!prepare(pane, &result, cx).unwrap());
                assert!(opened(pane).is_empty());

                let mut history = pane.history.clone();
                let body = Arc::new(Tool::new(&call("second")));
                history
                    .turn_mut("turn")
                    .unwrap()
                    .install_tool(&key, 2, body);
                pane.receive(Update::History(history), cx);
                assert!(!prepare(pane, &result, cx).unwrap());
                assert!(opened(pane).is_empty());
                pane.receive(Update::Finished(request, None), cx);
                assert!(!prepare(pane, &result, cx).unwrap());
                assert_eq!(opened(pane), ["second"]);
                assert!(!prepare(pane, &result, cx).unwrap());
                assert!(requests.is_empty());
            },
            |pane, cx| {
                assert!(prepare(pane, &result, cx).unwrap());
                assert_eq!(opened(pane), ["second"]);
            },
        );
    }

    #[test]
    fn a_failed_or_uninstalled_body_cannot_use_the_preview_or_retry() {
        for failure in [Some("private".to_owned()), None] {
            chat(|pane, cx, requests| {
                grouped(pane, deferred("second"), cx);
                let result = FrameToolResult::new(2).unwrap();
                assert!(!prepare(pane, &result, cx).unwrap());
                pane.receive(Update::Finished(requests.try_recv().unwrap(), failure), cx);
                let error = prepare(pane, &result, cx).unwrap_err();
                assert!(!format!("{error:#}").contains("private"));
                assert!(requests.is_empty() && opened(pane).is_empty());
            });
        }
    }

    #[test]
    fn changed_positions_and_foreign_resources_never_open_a_replacement() {
        chat(|pane, cx, requests| {
            let mut wrong = deferred("second");
            wrong["detailResource"]["itemId"] = json!("other");
            grouped(pane, wrong, cx);
            let result = FrameToolResult::new(2).unwrap();
            assert!(prepare(pane, &result, cx).is_err());
            assert!(requests.is_empty());

            let result = FrameToolResult::new(1).unwrap();
            assert!(!prepare(pane, &result, cx).unwrap());
            let pending = requests.try_recv().unwrap();
            install(
                pane,
                vec![turn("turn", &[call("before"), call("first")])],
                cx,
            );
            pane.receive(Update::Finished(pending, None), cx);
            assert!(prepare(pane, &result, cx).is_err());
            assert!(requests.is_empty() && opened(pane).is_empty());
        });
    }
}
